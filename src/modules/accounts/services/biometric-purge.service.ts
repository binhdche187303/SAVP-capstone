import { currentAuditIp } from '../../../common/utils/audit-request-context.js';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import { StorageProvider } from '../../recording/entities/media-file.entity.js';
import { CloudinaryService } from '../../storage/cloudinary.service.js';
import { StorageService } from '../../storage/storage.service.js';

export type BiometricPurgeStatus = 'done' | 'pending' | 'failed';

export interface BiometricPurgeResult {
  faceProfileId: string;
  status: BiometricPurgeStatus;
  deletedFiles: number;
  keptAsAvatar: number;
  failedKeys: string[];
}

/** Sau ngần này lần thử mà vẫn lỗi → `failed`, cần người kiểm tra (vẫn hiện trong log + audit). */
const MAX_ATTEMPTS = 10;
const BATCH = 50;

/**
 * ISO F06 — xoá THẬT dữ liệu sinh trắc khi hồ sơ khuôn mặt bị xoá.
 *
 * Trước đây xoá ở trang quản trị chỉ đặt `face_profiles.deleted_at` (xoá mềm): ảnh gốc + media_files còn nguyên.
 * Nay: xoá file ảnh khỏi kho, đánh dấu media_files đã xoá, ghi trạng thái vào `face_profiles.metadata_json.purge`
 * (`done` / `pending` kèm số lần thử / `failed`) và audit `biometric.purge`. Cron mỗi giờ thử lại hồ sơ chưa xong —
 * cũng dọn luôn các hồ sơ đã xoá mềm từ trước.
 *
 * Gỡ khuôn mặt trên thiết bị (HGVision / IVSS) do cron đối soát của từng bên làm (gỡ user không còn hồ sơ active);
 * service này chỉ ghi nhận còn bao nhiêu mapping thiết bị chưa gỡ để đối soát.
 * File đang là ảnh đại diện của chính người dùng thì giữ file (vẫn đánh dấu media đã xoá).
 */
@Injectable()
export class BiometricPurgeService {
  private readonly logger = new Logger(BiometricPurgeService.name);
  private running = false;

  constructor(
    private readonly dataSource: DataSource,
    private readonly storageService: StorageService,
    private readonly cloudinaryService: CloudinaryService,
    private readonly configService: ConfigService,
  ) {}

  async purgeFaceProfile(faceProfileId: string): Promise<BiometricPurgeResult> {
    const [fp]: Array<{
      user_id: string;
      primary_image_file_id: string | null;
      attempts: number;
    }> = await this.dataSource.query(
      `SELECT user_id, primary_image_file_id,
              COALESCE((metadata_json->'purge'->>'attempts')::int, 0) AS attempts
         FROM face_profiles WHERE id = $1 AND deleted_at IS NOT NULL`,
      [faceProfileId],
    );
    if (!fp) {
      return { faceProfileId, status: 'done', deletedFiles: 0, keptAsAvatar: 0, failedKeys: [] };
    }

    const media: Array<{
      id: string;
      storage_key: string;
      storage_provider: string;
      is_avatar: boolean;
      shared: boolean;
    }> = await this.dataSource.query(
      `SELECT m.id, m.storage_key, m.storage_provider,
              EXISTS (SELECT 1 FROM users u WHERE u.avatar_url IS NOT NULL
                        AND right(u.avatar_url, length(m.storage_key)) = m.storage_key) AS is_avatar,
              -- cùng file còn được hồ sơ khác (chưa xoá) dùng → không xoá file
              EXISTS (SELECT 1 FROM face_profiles o
                       WHERE o.deleted_at IS NULL AND o.id <> $1 AND o.primary_image_file_id = m.id) AS shared
         FROM media_files m
        WHERE m.deleted_at IS NULL
          AND ((m.related_entity_type = 'face_profile' AND m.related_entity_id = $1) OR m.id = $2)`,
      [faceProfileId, fp.primary_image_file_id],
    );

    const failedKeys: string[] = [];
    const done: string[] = [];
    let deletedFiles = 0;
    let keptAsAvatar = 0;
    for (const m of media) {
      if (m.shared) continue;
      if (m.is_avatar) {
        keptAsAvatar++;
        done.push(m.id);
        continue;
      }
      try {
        if (m.storage_provider === StorageProvider.CLOUD_PROVIDER) {
          await this.cloudinaryService.deleteImage(m.storage_key);
        } else {
          await this.storageService.deleteFile(m.storage_key);
        }
        deletedFiles++;
        done.push(m.id);
      } catch (e) {
        failedKeys.push(m.storage_key);
        this.logger.warn(
          `Không xoá được ảnh sinh trắc ${m.storage_key}: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
    }
    if (done.length) {
      await this.dataSource.query(
        `UPDATE media_files SET is_active = false, deleted_at = COALESCE(deleted_at, now()), file_url = NULL
          WHERE id = ANY($1::uuid[])`,
        [done],
      );
    }

    const [{ pending_devices }]: Array<{ pending_devices: number }> = await this.dataSource.query(
      `SELECT COUNT(*)::int AS pending_devices
         FROM device_user_mappings dm
        WHERE dm.user_id = $1 AND dm.deleted_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM face_profiles f
                           WHERE f.user_id = $1 AND f.status = 'active' AND f.deleted_at IS NULL)`,
      [fp.user_id],
    );

    const attempts = fp.attempts + 1;
    const status: BiometricPurgeStatus =
      failedKeys.length === 0 ? 'done' : attempts >= MAX_ATTEMPTS ? 'failed' : 'pending';
    const purge = {
      status,
      attempts,
      lastAttemptAt: new Date().toISOString(),
      deletedFiles,
      keptAsAvatar,
      failedKeys,
      pendingDeviceMappings: pending_devices,
    };
    await this.dataSource.query(
      `UPDATE face_profiles
          SET metadata_json = jsonb_set(COALESCE(metadata_json, '{}'::jsonb), '{purge}', $2::jsonb, true)
        WHERE id = $1`,
      [faceProfileId, JSON.stringify(purge)],
    );
    if (status !== 'pending') {
      await this.dataSource.query(
        `INSERT INTO audit_logs (user_id, action_type, entity_type, entity_id, new_value_json, severity, metadata_json, ip_address)
         VALUES (NULL, 'biometric.purge', 'face_profile', $1, $2::jsonb, $3, $4::jsonb, $5)`,
        [
          faceProfileId,
          JSON.stringify(purge),
          status === 'done' ? 'info' : 'warning',
          JSON.stringify({ targetUserId: fp.user_id }),
          currentAuditIp(),
        ],
      );
    }
    return { faceProfileId, status, deletedFiles, keptAsAvatar, failedKeys };
  }

  /** Thử lại các hồ sơ đã xoá nhưng chưa dọn xong ảnh (kể cả hồ sơ xoá mềm từ trước khi có F06). */
  @Cron(CronExpression.EVERY_HOUR, { name: 'biometric-purge' })
  async purgePending(): Promise<{ processed: number }> {
    if (!this.configService.get<boolean>('SCHEDULER_ENABLED', true)) return { processed: 0 };
    if (this.running) return { processed: 0 };
    this.running = true;
    let processed = 0;
    try {
      const rows: Array<{ id: string }> = await this.dataSource.query(
        `SELECT id FROM face_profiles
          WHERE deleted_at IS NOT NULL
            AND COALESCE(metadata_json->'purge'->>'status', '') NOT IN ('done', 'failed')
          ORDER BY deleted_at
          LIMIT ${BATCH}`,
      );
      for (const r of rows) {
        try {
          await this.purgeFaceProfile(r.id);
          processed++;
        } catch (e) {
          this.logger.warn(
            `Dọn ảnh sinh trắc ${r.id} lỗi: ${e instanceof Error ? e.message : String(e)}`,
          );
        }
      }
      if (processed) this.logger.log(`[biometric-purge] đã xử lý ${processed} hồ sơ`);
    } finally {
      this.running = false;
    }
    return { processed };
  }
}
