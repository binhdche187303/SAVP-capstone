import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  Logger,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, DataSource } from 'typeorm';
import { ConfigService } from '@nestjs/config';
import * as fs from 'fs';
import * as path from 'path';
import {
  MediaFileEntity,
  StorageProvider,
} from '../entities/media-file.entity.js';
import { ListMediaQueryDto } from '../dto/list-media-query.dto.js';
import { VisibilityDto } from '../dto/visibility.dto.js';
import { StorageService } from '../../storage/storage.service.js';
import { RedisService } from '../../redis/redis.service.js';

/** Vai trò xem được MỌI file media (quản trị). */
const MEDIA_READ_ALL_ROLES = ['BUSINESS_ADMIN', 'SYSTEM_ADMIN'];
/** Quyền xem mọi cuộc họp ⇒ xem được file gắn với cuộc họp. */
const MEETING_READ_ALL_PERMISSION = 'meeting.read.all';
/**
 * File KHÔNG gắn cuộc họp nhưng vốn dùng chung giữa người tạo và người duyệt/xử lý
 * (đính kèm yêu cầu đặt phòng, thiết bị, phòng...) — giữ hành vi cũ (chỉ cần quyền
 * recording.files.read). Mọi loại khác (ảnh sinh trắc, ảnh camera/sự kiện an ninh,
 * file báo cáo xuất...) chỉ người tải lên/người yêu cầu xuất hoặc quản trị mới đọc được.
 */
const SHARED_NON_MEETING_TYPES = new Set([
  'meeting_request',
  'equipment',
  'room',
  'room_booking',
  'no_show_case',
  'notification',
]);
/** Sau lần dùng đầu, link ký chỉ còn hiệu lực cho đúng client đó trong cửa sổ này (để tua video/audio). */
const SIGNED_DOWNLOAD_STREAM_WINDOW_SECONDS = 30 * 60;

/**
 * Kết quả resolve 1 media file để stream. `local` = đọc từ đĩa, `remote` = đọc từ
 * bucket s3/MinIO qua StorageService. Controller phân nhánh theo `kind`.
 */
export type ResolvedMedia =
  | {
      kind: 'local';
      path: string;
      size: number;
      mimeType: string;
      fileName: string;
    }
  | {
      kind: 'remote';
      storageKey: string;
      size: number;
      mimeType: string;
      fileName: string;
    };

export interface MediaSummary {
  id: string;
  fileName: string;
  fileType: string;
  mimeType: string;
  fileSizeBytes: string | null;
  durationSeconds: number | null;
  visibilityLevel: string;
  isActive: boolean;
  uploadedAt: Date;
  recordingSessionId: string | null;
  channelUserId: string | null;
}

/**
 * MediaFilesService (REC-006) — list/detail/playback-resolve/visibility cho media_files local.
 * Soft-delete qua @DeleteDateColumn (deleted_at). KHÔNG migration (DATA-01).
 */
@Injectable()
export class MediaFilesService {
  private readonly logger = new Logger(MediaFilesService.name);

  constructor(
    @InjectRepository(MediaFileEntity)
    private readonly repo: Repository<MediaFileEntity>,
    private readonly configService: ConfigService,
    private readonly storageService: StorageService,
    private readonly dataSource: DataSource,
    private readonly redisService: RedisService,
  ) {}

  /** UC-120: list theo meeting, phân trang, ẩn deleted. */
  async list(
    meetingId: string,
    query: ListMediaQueryDto,
    userId: string,
  ): Promise<{
    items: MediaSummary[];
    meta: { page: number; limit: number; total: number; totalPages: number };
  }> {
    await this.assertCanReadMeetingMedia(meetingId, userId);
    const page = query.page ?? 1;
    const limit = Math.min(query.limit ?? 20, 100);

    const qb = this.repo
      .createQueryBuilder('m')
      .where('m.meetingId = :meetingId', { meetingId })
      .andWhere('m.deletedAt IS NULL');

    if (query.fileType) {
      const types = query.fileType
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (types.length) {
        qb.andWhere('m.fileType IN (:...types)', { types });
      }
    }

    qb.orderBy('m.uploadedAt', 'DESC')
      .skip((page - 1) * limit)
      .take(limit);

    const [items, total] = await qb.getManyAndCount();
    return {
      items: items.map((m) => this.toSummary(m)),
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  }

  /** UC-121/UC-140: chi tiết đầy đủ (gồm metadataJson.probe + Signed URL khi cần). */
  async detail(
    fileId: string,
    userId: string,
  ): Promise<Record<string, unknown>> {
    const m = await this.loadActive(fileId);
    await this.assertCanReadMediaFile(m, userId);
    return {
      id: m.id,
      fileCode: m.fileCode,
      fileName: m.fileName,
      fileType: m.fileType,
      mimeType: m.mimeType,
      storageProvider: m.storageProvider,
      storageBucket: m.storageBucket,
      fileSizeBytes: m.fileSizeBytes,
      durationSeconds: m.durationSeconds,
      checksum: m.checksum,
      versionNo: m.versionNo,
      visibilityLevel: m.visibilityLevel,
      isActive: m.isActive,
      relatedEntityType: m.relatedEntityType,
      relatedEntityId: m.relatedEntityId,
      recordingSessionId: m.recordingSessionId,
      uploadedAt: m.uploadedAt,
      metadataJson: m.metadataJson,
      downloadUrl: this.buildSignedDownloadUrl(m),
    };
  }

  /**
   * UC-140 (BR2): sinh Signed URL để client tải/mở file.
   * - `cloud_provider` (VD: Cloudinary): dùng thẳng file_url công khai đã lưu.
   * - `local`/`s3`/`minio`: sinh short-lived signed token qua secure-download endpoint.
   * Trả null nếu không sinh được (không chặn response detail chỉ vì lỗi này).
   */
  buildSignedDownloadUrl(m: MediaFileEntity): string | null {
    if (m.storageProvider === StorageProvider.CLOUD_PROVIDER) {
      return m.fileUrl ?? null;
    }
    try {
      const baseUrl = this.configService
        .get<string>('API_PUBLIC_BASE_URL', 'http://localhost:3000')
        .replace(/\/$/, '');
      const ttl = this.configService.get<number>(
        'MEDIA_DOWNLOAD_TOKEN_TTL_SECONDS',
        120,
      );
      const signed = this.storageService.generateSignedDownloadToken(m.id, ttl);
      return `${baseUrl}/api/v1/media-files/${m.id}/secure-download?token=${signed.token}`;
    } catch (err) {
      this.logger.warn(
        `Failed to generate signed download URL for ${m.id}: ${err instanceof Error ? err.message : err}`,
      );
      return null;
    }
  }

  /**
   * UC-122: resolve file để controller stream.
   *
   * Hỗ trợ CẢ HAI nơi lưu, vì hai luồng ghi dữ liệu khác nhau:
   *  - `local`  — ffmpeg ghi video thẳng ra đĩa (recording-session.service.ts hard-code
   *    'local'). SEC: storage_key PHẢI nằm trong RECORDING_STORAGE_PATH (chống traversal).
   *  - `s3`/`minio` — audio upload đi qua StorageService, lưu `storageProvider: <driver>`.
   *
   * Trước 2026-07-31 hàm này chỉ chấp nhận LOCAL, nên sau khi deploy đổi sang
   * STORAGE_DRIVER=s3 thì MỌI file upload đều 404 (kể cả file tồn tại thật trong bucket) —
   * kéo theo cả secure-download vì nó gọi lại hàm này.
   */
  async resolvePlayback(
    fileId: string,
    userId?: string,
  ): Promise<ResolvedMedia> {
    const m = await this.loadActive(fileId);
    // userId bỏ trống CHỈ khi gọi từ resolveSecureDownload (đã xác thực bằng link ký).
    if (userId !== undefined) await this.assertCanReadMediaFile(m, userId);
    if (!m.storageKey) {
      throw this.notFound();
    }

    if (
      m.storageProvider === StorageProvider.S3 ||
      m.storageProvider === StorageProvider.MINIO
    ) {
      // Object key luôn là đường dẫn tương đối trong bucket — chặn key tuyệt đối
      // hoặc có '..' trước khi đưa xuống SDK.
      if (m.storageKey.startsWith('/') || m.storageKey.includes('..')) {
        throw this.notFound();
      }
      let size: number;
      try {
        size = await this.storageService.getObjectSize(m.storageKey);
      } catch (err) {
        // Object không còn trong bucket (hoặc bucket/driver sai cấu hình) → 404,
        // KHÔNG lộ chi tiết hạ tầng ra response.
        this.logger.warn(
          `Playback resolve failed for ${m.id} (key=${m.storageKey}): ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
        throw this.notFound();
      }
      return {
        kind: 'remote',
        storageKey: m.storageKey,
        size,
        mimeType: m.mimeType,
        fileName: m.fileName,
      };
    }

    if (m.storageProvider !== StorageProvider.LOCAL) {
      throw this.notFound();
    }

    // `storageProvider: local` che 2 quy ước ghi file khác nhau:
    //  - ffmpeg ghi video thẳng ra đĩa (recording-session.service.ts) → storage_key
    //    là ĐƯỜNG DẪN TUYỆT ĐỐI đã nằm sẵn dưới RECORDING_STORAGE_PATH.
    //  - Mọi upload qua StorageService (audio track khi STORAGE_DRIVER=local, agenda
    //    attachment — feat-attach-meeting-agenda-document, minutes attachment, ...)
    //    → storage_key là KEY TƯƠNG ĐỐI (vd 'agenda-attachments/<uuid>.pdf'), không
    //    hề nằm dưới RECORDING_STORAGE_PATH. Trước 2026-08-05, nhánh này bị đối xử
    //    như ffmpeg-video nên mọi file loại thứ 2 ném ENOENT/500 khi tải (agenda
    //    attachment upload 201 OK nhưng secure-download luôn 500 — không do
    //    STORAGE_DRIVER=s3 như bug 2026-07-31 mà do lẫn 2 quy ước path khi driver=local).
    if (!path.isAbsolute(m.storageKey)) {
      let size: number;
      try {
        size = await this.storageService.getObjectSize(m.storageKey);
      } catch (err) {
        this.logger.warn(
          `Local (StorageService) resolve failed for ${m.id} (key=${m.storageKey}): ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
        throw this.notFound();
      }
      return {
        kind: 'remote',
        storageKey: m.storageKey,
        size,
        mimeType: m.mimeType,
        fileName: m.fileName,
      };
    }

    const baseDir = this.configService.get<string>(
      'RECORDING_STORAGE_PATH',
      './storage/recordings',
    );
    let base: string;
    try {
      base = fs.realpathSync(path.resolve(baseDir));
    } catch {
      // Thư mục recordings chưa từng được tạo (chưa có video nào ghi trên môi
      // trường này) → file chắc chắn không tồn tại, trả 404 sạch thay vì để
      // realpathSync ném ENOENT chưa bắt (crash 500).
      throw this.notFound();
    }
    const resolved = path.resolve(m.storageKey);
    if (!resolved.startsWith(base + path.sep)) {
      throw this.notFound(); // file ngoài storage dir → KHÔNG serve.
    }
    if (!fs.existsSync(resolved)) {
      throw this.notFound();
    }
    const size = fs.statSync(resolved).size;
    return {
      kind: 'local',
      path: resolved,
      size,
      mimeType: m.mimeType,
      fileName: m.fileName,
    };
  }

  /**
   * ACCT-AVATAR-REVIEW-001: resolve cho secure-download — hỗ trợ local (đĩa),
   * s3/minio (stream từ bucket) và cloud_provider (redirect sang file_url,
   * VD: Cloudinary, vì backend không lưu bytes của các file này).
   */
  async resolveSecureDownload(
    fileId: string,
  ): Promise<{ kind: 'redirect'; url: string } | ResolvedMedia> {
    const m = await this.loadActive(fileId);
    if (m.storageProvider === StorageProvider.CLOUD_PROVIDER) {
      if (!m.fileUrl) throw this.notFound();
      return { kind: 'redirect', url: m.fileUrl };
    }
    return this.resolvePlayback(fileId);
  }

  /** UC-123: hide (is_active=false) hoặc soft_delete (deleted_at). */
  async setVisibility(
    fileId: string,
    dto: VisibilityDto,
    userId: string,
  ): Promise<{ fileId: string; isActive: boolean; updatedAt: Date }> {
    const m = await this.loadActive(fileId);
    await this.assertCanManageMediaFile(m, userId);

    const updatedAt = new Date();
    if (dto.action === 'hide') {
      await this.repo.update(fileId, { isActive: false });
      return { fileId, isActive: false, updatedAt };
    }
    // soft_delete
    await this.repo.softDelete(fileId);
    return { fileId, isActive: m.isActive, updatedAt };
  }

  /**
   * Quyền ĐỌC 1 file media (chi tiết / link tải / phát lại). Trước đây chỉ cần quyền chung
   * recording.files.read (mọi EMPLOYEE đều có) ⇒ biết UUID là tải được file của người khác
   * (ghi âm cuộc họp khác, ảnh sinh trắc, file báo cáo...). Nay:
   *  - người tải lên / chủ kênh ghi âm, hoặc quản trị (BUSINESS_ADMIN/SYSTEM_ADMIN): luôn được;
   *  - file gắn cuộc họp: người tổ chức / chủ trì / thư ký / người tham dự, hoặc có meeting.read.all;
   *  - file báo cáo xuất: người đã yêu cầu xuất (background_jobs.requested_by);
   *  - loại dùng chung (SHARED_NON_MEETING_TYPES): giữ hành vi cũ;
   *  - còn lại: từ chối.
   */
  async assertCanReadMediaFile(
    m: MediaFileEntity,
    userId: string,
  ): Promise<void> {
    if (!userId) throw this.readDenied();
    if (m.uploadedBy === userId || m.channelUserId === userId) return;

    const authz = await this.loadReadAuthz(userId);
    if (authz.isAdmin) return;

    if (m.meetingId) {
      if (
        authz.meetingReadAll ||
        (await this.isMeetingMember(m.meetingId, userId))
      ) {
        return;
      }
      throw this.readDenied();
    }

    const jobRows: unknown[] = await this.dataSource.manager.query(
      `SELECT 1 FROM background_jobs
        WHERE requested_by = $2
          AND (output_file_id = $1 OR id::text = $3)
        LIMIT 1`,
      [m.id, userId, m.relatedEntityId ?? ''],
    );
    if (jobRows.length > 0) return;

    if (m.relatedEntityType && SHARED_NON_MEETING_TYPES.has(m.relatedEntityType)) {
      return;
    }
    throw this.readDenied();
  }

  /** Danh sách file của 1 cuộc họp: chỉ thành viên cuộc họp hoặc người xem được mọi cuộc họp. */
  private async assertCanReadMeetingMedia(
    meetingId: string,
    userId: string,
  ): Promise<void> {
    if (!userId) throw this.readDenied();
    const authz = await this.loadReadAuthz(userId);
    if (authz.isAdmin || authz.meetingReadAll) return;
    if (await this.isMeetingMember(meetingId, userId)) return;
    throw this.readDenied();
  }

  private async loadReadAuthz(
    userId: string,
  ): Promise<{ isAdmin: boolean; meetingReadAll: boolean }> {
    const rows: Array<{ role_code: string | null; permission_code: string | null }> =
      await this.dataSource.manager.query(
        `SELECT DISTINCT r.role_code, p.permission_code
           FROM user_roles ur
           JOIN roles r ON r.id = ur.role_id
           LEFT JOIN role_permissions rp ON rp.role_id = r.id
           LEFT JOIN permissions p ON p.id = rp.permission_id AND p.is_active = true
          WHERE ur.user_id = $1
            AND ur.is_active = true
            AND (ur.expired_at IS NULL OR ur.expired_at > now())
            AND r.is_active = true`,
        [userId],
      );
    return {
      isAdmin: rows.some(
        (r) => !!r.role_code && MEDIA_READ_ALL_ROLES.includes(r.role_code),
      ),
      meetingReadAll: rows.some(
        (r) => r.permission_code === MEETING_READ_ALL_PERMISSION,
      ),
    };
  }

  private async isMeetingMember(
    meetingId: string,
    userId: string,
  ): Promise<boolean> {
    const rows: unknown[] = await this.dataSource.manager.query(
      `SELECT 1
         FROM meetings mt
        WHERE mt.id = $1
          AND mt.deleted_at IS NULL
          AND (
            mt.organizer_id = $2::uuid
            OR mt.host_id = $2::uuid
            OR mt.secretary_id = $2::uuid
            OR EXISTS (
              SELECT 1 FROM meeting_participants mp
               WHERE mp.meeting_id = mt.id AND mp.user_id = $2::uuid
            )
          )
        LIMIT 1`,
      [meetingId, userId],
    );
    return rows.length > 0;
  }

  private readDenied(): ForbiddenException {
    return new ForbiddenException({
      code: 'PERMISSION_DENIED',
      message: 'Bạn không có quyền xem file này.',
    });
  }

  /**
   * Link ký (secure-download) dùng 1 lần theo client: lần dùng ĐẦU (phải trước khi token hết
   * hạn) "nhận" nonce cho client đó; các request sau (tua video/audio, Range) chỉ được chấp
   * nhận từ đúng client này trong cửa sổ ngắn. Ai nhặt được URL từ log/lịch sử sau đó đều bị từ chối.
   * Redis lỗi ⇒ từ chối (fail-closed).
   */
  async claimSignedDownload(
    nonce: string,
    expiresAtMs: number,
    clientKey: string,
  ): Promise<boolean> {
    const key = `media-dl:claim:${nonce}`;
    try {
      if (Date.now() <= expiresAtMs) {
        const claimed = await this.redisService.setNxWithTtl(
          key,
          clientKey,
          SIGNED_DOWNLOAD_STREAM_WINDOW_SECONDS,
        );
        if (claimed) return true;
      }
      const owner = await this.redisService.get(key);
      return owner !== null && owner === clientKey;
    } catch (err) {
      this.logger.warn(
        `Không kiểm tra được link ký tải file: ${err instanceof Error ? err.message : err}`,
      );
      return false;
    }
  }

  private async assertCanManageMediaFile(
    m: MediaFileEntity,
    userId: string,
  ): Promise<void> {
    const roleRows: Array<{ role_code: string }> =
      await this.dataSource.manager.query(
        `SELECT r.role_code FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = $1 AND r.is_active = true`,
        [userId],
      );
    const isPrivileged = roleRows.some((r) =>
      ['BUSINESS_ADMIN', 'MANAGER', 'SYSTEM_ADMIN'].includes(r.role_code),
    );
    if (isPrivileged) return;

    if (!m.meetingId) {
      throw new ForbiddenException({
        code: 'PERMISSION_DENIED',
        message: 'Chỉ Host của meeting mới được xóa audio này.',
      });
    }

    const hostRows: Array<{ id: string }> = await this.dataSource.manager.query(
      `SELECT id FROM meeting_participants WHERE meeting_id = $1 AND user_id = $2 AND participant_role = 'host'`,
      [m.meetingId, userId],
    );
    if (!hostRows || hostRows.length === 0) {
      throw new ForbiddenException({
        code: 'PERMISSION_DENIED',
        message: 'Chỉ Host của meeting mới được xóa audio này.',
      });
    }
  }

  /** Load 1 media_file chưa xóa mềm; 404 nếu thiếu/đã xóa. */
  private async loadActive(fileId: string): Promise<MediaFileEntity> {
    const m = await this.repo.findOne({ where: { id: fileId } });
    if (!m) throw this.notFound();
    return m;
  }

  private notFound(): NotFoundException {
    return new NotFoundException({
      code: 'MEDIA_FILE_NOT_FOUND',
      message: 'Media file not found.',
    });
  }

  private toSummary(m: MediaFileEntity): MediaSummary {
    return {
      id: m.id,
      fileName: m.fileName,
      fileType: m.fileType,
      mimeType: m.mimeType,
      fileSizeBytes: m.fileSizeBytes,
      durationSeconds: m.durationSeconds,
      visibilityLevel: m.visibilityLevel,
      isActive: m.isActive,
      uploadedAt: m.uploadedAt,
      recordingSessionId: m.recordingSessionId,
      channelUserId: m.channelUserId,
    };
  }
}
