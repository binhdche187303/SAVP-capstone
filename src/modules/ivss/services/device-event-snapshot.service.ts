import { readFile } from 'node:fs/promises';
import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  Logger,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { DataSource } from 'typeorm';
import { HGVISION_CLIENT } from '../../hgvision/hgvision.constants.js';
import type { HgvisionClient } from '../../hgvision/hgvision.client.js';
import { StorageService } from '../../storage/storage.service.js';
import { AuthzReadRepository } from '../../auth/repositories/authz-read.repository.js';
import { saveEventSnapshot } from '../../../common/utils/save-event-snapshot.util.js';

interface EventRow {
  snapshot_file_id: string | null;
  owner_user_id: string | null;
  remote_image_path: string | null;
  remote_plate_image_path: string | null;
}

interface BodyRow {
  event_time: Date | string;
  remote_object_image_path: string | null;
  hg_object_id: string | null;
  camera_name: string | null;
  sz_uid: string | null;
}

/**
 * full = ảnh đã lưu / ảnh toàn cảnh; plate = ảnh cắt biển số (chỉ nguồn HGVision);
 * body = ảnh toàn thân người (HGVision object_image_path), không có thì trả như full.
 */
export type SnapshotKind = 'full' | 'plate' | 'body';
interface MediaFileRow {
  storage_key: string;
  mime_type: string;
  file_name: string;
}

export interface DeviceEventSnapshot {
  buffer: Buffer;
  mimeType: string;
  fileName: string;
  /** true = ảnh lấy trực tiếp từ HGVision (cho phép trình duyệt cache). */
  remote?: boolean;
}

/** Role được xem snapshot của BẤT KỲ event nào — không giới hạn chủ nhân. */
// GUARD: bảo vệ xem ảnh xe/khuôn mặt mọi sự kiện cổng (trang Xe vào ra, Trực cổng) — sự kiện
// ANPR không có userId nên trước đây GUARD luôn bị SELF_ONLY → "Không có ảnh" (2026-11-26).
const ELEVATED_ROLES = ['SYSTEM_ADMIN', 'BUSINESS_ADMIN', 'MANAGER', 'GUARD'];
/** Ảnh lúc quét ở máy điểm danh: chỉ quản trị và chính người đó. */
const KIOSK_PHOTO_ROLES = ['BUSINESS_ADMIN', 'SYSTEM_ADMIN'];

/**
 * DeviceEventSnapshotService (F-F) — đọc ảnh snapshot đã lưu bởi F-B/F-C/F-D
 * (iot_device_events.snapshot_file_id → media_files). READ-ONLY, KHÔNG đụng luồng
 * ghi. Stream bytes trực tiếp (KHÔNG trả publicUrl) — storage local hiện KHÔNG có
 * static file serving nào wire vào STORAGE_PUBLIC_BASE_URL, nên chỉ cách chắc chắn
 * chạy đúng trên cả driver local/s3 là đọc bytes qua storageService.downloadFile().
 *
 * [FIX 2026-08-13] Ownership-check cho EMPLOYEE — permission `ivss.access_log.read`
 * (gate ở IvssDeviceEventSnapshotController) vừa mở cho EMPLOYEE (modal presence tự
 * xem chính mình), nhưng permission đó KHÔNG tự giới hạn phạm vi theo route (dùng
 * chung cho Room Access Logs/Zone Access/User Journey — vốn chỉ SYSTEM_ADMIN/
 * BUSINESS_ADMIN/MANAGER trước đây). EMPLOYEE giờ CHỈ xem được ảnh của event có
 * `payload_json->>'userId'` khớp đúng chính họ — chặn dò UUID xem ảnh người khác.
 * SYSTEM_ADMIN/BUSINESS_ADMIN/MANAGER giữ nguyên KHÔNG giới hạn (0 thay đổi hành vi).
 * Không đủ dữ liệu để xác định chủ nhân (event thuộc domain khác không có `userId`
 * trong payload, VD ANPR/security alert) → mặc định TỪ CHỐI cho EMPLOYEE (an toàn hơn
 * mặc định cho phép).
 */
@Injectable()
export class DeviceEventSnapshotService {
  private readonly logger = new Logger(DeviceEventSnapshotService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly storageService: StorageService,
    private readonly authzRepo: AuthzReadRepository,
    private readonly moduleRef: ModuleRef,
  ) {}

  async getSnapshot(
    eventId: string,
    callerId: string,
    kind: SnapshotKind = 'full',
  ): Promise<DeviceEventSnapshot> {
    const eventRows: EventRow[] = await this.dataSource.manager.query(
      `SELECT snapshot_file_id, payload_json->>'userId' AS owner_user_id,
              payload_json->>'remoteImagePath' AS remote_image_path,
              payload_json->>'remotePlateImagePath' AS remote_plate_image_path
         FROM iot_device_events WHERE id = $1 LIMIT 1`,
      [eventId],
    );
    const kioskScan = eventRows[0] ? null : await this.kioskScan(eventId);
    const event = eventRows[0] ?? kioskScan;
    // Ảnh lưu trên máy (khuôn mặt) dùng cho 'full' và làm dự phòng cho 'body' (sự kiện cũ/replay
    // không có đường dẫn HGVision, chỉ có file lưu) — biển số thì không.
    const snapshotFileId = kind === 'plate' ? null : event?.snapshot_file_id;
    // Đường dẫn ảnh HGVision lấy từ DB theo eventId — client KHÔNG bao giờ gửi path.
    const remotePath =
      kind === 'plate'
        ? event?.remote_plate_image_path
        : event?.remote_image_path || event?.remote_plate_image_path;
    if (!snapshotFileId && !remotePath) {
      throw new NotFoundException({
        code: 'DEVICE_EVENT_SNAPSHOT_NOT_FOUND',
        message: 'Sự kiện không tồn tại hoặc không có ảnh snapshot.',
      });
    }

    const { roles } =
      await this.authzRepo.getEffectiveRolesAndPermissions(callerId);
    const allowedRoles = kioskScan ? KIOSK_PHOTO_ROLES : ELEVATED_ROLES;
    const isElevated = roles.some((r) => allowedRoles.includes(r));
    if (!isElevated && event.owner_user_id !== callerId) {
      throw new ForbiddenException({
        success: false,
        message: 'You can only view your own snapshot',
        error: { code: 'SELF_ONLY', details: {} },
      });
    }

    if (kind === 'body') {
      const bodyPath = await this.resolveBodyImagePath(eventId);
      if (bodyPath) {
        try {
          return await this.fetchRemote(bodyPath);
        } catch {
          // ảnh toàn thân không còn trên HGVision → dùng ảnh khuôn mặt như cũ
        }
      }
    }

    if (!snapshotFileId) return this.fetchRemote(remotePath!);

    const mediaRows: MediaFileRow[] = await this.dataSource.manager.query(
      `SELECT storage_key, mime_type, file_name FROM media_files WHERE id = $1 LIMIT 1`,
      [snapshotFileId],
    );
    const media = mediaRows[0];
    if (!media) {
      // Bản ghi file mất nhưng sự kiện còn đường dẫn HGVision ⇒ lấy ảnh từ HGVision.
      if (remotePath) return this.fetchRemote(remotePath);
      throw new NotFoundException({
        code: 'DEVICE_EVENT_SNAPSHOT_NOT_FOUND',
        message: 'File ảnh snapshot không tồn tại.',
      });
    }

    let buffer: Buffer;
    try {
      buffer = await this.storageService.downloadFile(media.storage_key);
    } catch (err) {
      // File lưu trên máy không còn (dọn ổ / đổi thư mục lưu) ⇒ thử ảnh gốc bên HGVision.
      if (!remotePath) throw err;
      this.logger.warn(
        `Snapshot ${snapshotFileId} không đọc được (${(err as Error).message}) — lấy từ HGVision`,
      );
      return this.fetchRemote(remotePath);
    }
    return {
      buffer,
      mimeType: media.mime_type,
      fileName: media.file_name,
    };
  }

  /** eventId cũng có thể là một lượt quét ở máy điểm danh (lịch sử ra/vào cuộc họp dùng chung khung xem ảnh). */
  private async kioskScan(scanId: string): Promise<EventRow | null> {
    const rows: EventRow[] = await this.dataSource.manager.query(
      `SELECT media_file_id AS snapshot_file_id, user_id::text AS owner_user_id,
              NULL AS remote_image_path, NULL AS remote_plate_image_path
         FROM attendance_kiosk_scans WHERE id = $1`,
      [scanId],
    );
    return rows[0] ?? null;
  }

  /**
   * Sự kiện chỉ có đường dẫn ảnh HGVision (người lạ) → tải ảnh về lưu thật (media_files) và gắn
   * vào sự kiện, để làm bằng chứng lâu dài (vd. khi đưa vào danh sách theo dõi). Đã có ảnh lưu →
   * trả luôn id đó. Không có ảnh / HGVision đã xóa → null (không throw).
   */
  async materialize(eventId: string): Promise<string | null> {
    const rows: EventRow[] = await this.dataSource.manager.query(
      `SELECT snapshot_file_id, payload_json->>'userId' AS owner_user_id,
              payload_json->>'remoteImagePath' AS remote_image_path,
              payload_json->>'remotePlateImagePath' AS remote_plate_image_path
         FROM iot_device_events WHERE id = $1 LIMIT 1`,
      [eventId],
    );
    const event = rows[0];
    if (!event) return null;
    if (event.snapshot_file_id) return event.snapshot_file_id;
    if (!event.remote_image_path) return null;
    try {
      const snap = await this.fetchRemote(event.remote_image_path);
      const fileId = await saveEventSnapshot(this.dataSource, this.storageService, {
        imageBase64: snap.buffer.toString('base64'),
        folder: 'stranger-snapshots',
        relatedEntityType: 'ivss_device_event',
      });
      if (fileId) {
        await this.dataSource.manager.query(
          `UPDATE iot_device_events SET snapshot_file_id = $2 WHERE id = $1 AND snapshot_file_id IS NULL`,
          [eventId, fileId],
        );
      }
      return fileId;
    } catch {
      return null;
    }
  }

  /**
   * Đường dẫn ảnh toàn thân HGVision của sự kiện khuôn mặt. Sự kiện mới lưu sẵn
   * payload.remoteObjectImagePath; sự kiện cũ tra lịch sử HGVision (cùng camera, cùng object_id
   * hoặc cùng định danh, gần thời điểm nhất) rồi lưu lại vào payload để lần sau không tra nữa.
   */
  private async resolveBodyImagePath(eventId: string): Promise<string | null> {
    const rows: BodyRow[] = await this.dataSource.manager.query(
      `SELECT event_time,
              payload_json->>'remoteObjectImagePath' AS remote_object_image_path,
              payload_json->>'hgObjectId' AS hg_object_id,
              payload_json->>'cameraName' AS camera_name,
              payload_json->>'szUid' AS sz_uid
         FROM iot_device_events WHERE id = $1 LIMIT 1`,
      [eventId],
    );
    const row = rows[0];
    if (!row) return null;
    if (row.remote_object_image_path) return row.remote_object_image_path;
    if (!row.camera_name || (!row.hg_object_id && !row.sz_uid)) return null;
    const client = this.hgClient();
    if (!client) return null;
    const center = Math.floor(new Date(row.event_time).getTime() / 1000);
    try {
      const page = await client.searchHistory({
        startTime: center - 120,
        endTime: center + 120,
        cameraIds: [row.camera_name],
        ...(row.sz_uid ? { faceIdent: row.sz_uid } : { hasFace: true }),
        pageSize: 50,
      });
      const objs = Array.isArray(page?.data) ? page.data : [];
      const match = row.hg_object_id
        ? objs.find((o) => o.object_id === row.hg_object_id)
        : objs
            .map((o) => ({ o, gap: Math.abs((o.first_timestamp ?? o.last_timestamp ?? 0) - center) }))
            .sort((a, b) => a.gap - b.gap)
            .find((c) => c.gap <= 10)?.o;
      const path = match?.object_image_path;
      if (!path) return null;
      await this.dataSource.manager
        .query(
          `UPDATE iot_device_events
              SET payload_json = COALESCE(payload_json, '{}'::jsonb) || jsonb_build_object('remoteObjectImagePath', $2::text)
            WHERE id = $1`,
          [eventId, path],
        )
        .catch(() => undefined);
      return path;
    } catch {
      return null;
    }
  }

  private hgClient(): HgvisionClient | undefined {
    try {
      return this.moduleRef.get<HgvisionClient>(HGVISION_CLIENT, { strict: false });
    } catch {
      return undefined;
    }
  }

  /** Proxy ảnh từ HGVision (token chỉ nằm ở BE). HGVision lỗi/xóa ảnh → 404. */
  private async fetchRemote(path: string): Promise<DeviceEventSnapshot> {
    let client: HgvisionClient | undefined;
    try {
      client = this.moduleRef.get<HgvisionClient>(HGVISION_CLIENT, {
        strict: false,
      });
    } catch {
      client = undefined;
    }
    try {
      if (!client) throw new Error('no client');
      const base64 = await client.fetchImageBase64(path);
      return {
        buffer: Buffer.from(base64, 'base64'),
        mimeType: 'image/jpeg',
        fileName: path.split('/').pop() || 'snapshot.jpg',
        remote: true,
      };
    } catch {
      try {
        const buffer = await readFile(path);
        return {
          buffer,
          mimeType: "image/jpeg",
          fileName: path.split("/").pop() || "snapshot.jpg",
        };
      } catch {}
      throw new NotFoundException({
        code: 'DEVICE_EVENT_SNAPSHOT_NOT_FOUND',
        message: 'Ảnh trên HGVision không còn hoặc không truy cập được.',
      });
    }
  }
}
