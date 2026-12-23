import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import { StorageProvider } from '../../recording/entities/media-file.entity.js';
import { CloudinaryService } from '../../storage/cloudinary.service.js';
import { StorageService } from '../../storage/storage.service.js';

/** Ảnh chụp tự động theo sự kiện camera — dữ liệu cá nhân, xoá sau `snapshot_retention_days`. */
export const SNAPSHOT_ENTITY_TYPES = [
  'ivss_device_event',
  'anpr_device_event',
  'camera_face_event',
  'crowd_alert_snapshot',
  'attendance_kiosk_scan', // ảnh lúc quét ở máy điểm danh
] as const;

export interface RetentionPolicy {
  enabled: boolean;
  snapshotDays: number;
  accessLogDays: number;
  auditLogDays: number;
}

export interface RetentionRunResult {
  policy: RetentionPolicy;
  snapshots: number;
  snapshotFileErrors: number;
  deviceEvents: number;
  gateLogs: number;
  presenceEvents: number;
  auditLogs: number;
  timedOut: boolean;
}

const BATCH = 2000;
/** Mỗi lượt chạy tối đa 20 phút; còn lại để đêm sau (lần đầu có thể nhiều dữ liệu). */
const TIME_BUDGET_MS = 20 * 60 * 1000;

/**
 * ISO F09 — giới hạn thời gian lưu dữ liệu cá nhân.
 *
 * Mỗi đêm 04:30 (sau backup 02:00 và lượt chép NAS sau 03:00) xoá:
 *  - ảnh chụp sự kiện quá `snapshot_retention_days` (xoá file + bản ghi media_files), trừ ảnh của cảnh báo
 *    an ninh chưa đóng;
 *  - nhật ký ra vào cổng, sự kiện camera, lịch sử di chuyển quá `access_log_retention_days`;
 *  - audit log quá `audit_log_retention_days`.
 * Thời hạn đọc từ system_configs (trang Cấu hình hệ thống), mặc định 90 / 365 / 365 ngày. Mỗi lượt ghi
 * 1 audit `data_retention.purge` kèm số lượng đã xoá. Khoá ngoại tới các bảng này đều ON DELETE SET NULL.
 */
@Injectable()
export class DataRetentionService {
  private readonly logger = new Logger(DataRetentionService.name);
  private running = false;

  constructor(
    private readonly dataSource: DataSource,
    private readonly storageService: StorageService,
    private readonly cloudinaryService: CloudinaryService,
    private readonly configService: ConfigService,
  ) {}

  async loadPolicy(): Promise<RetentionPolicy> {
    const rows: Array<{ config_key: string; config_value: string }> = await this.dataSource.query(
      `SELECT DISTINCT ON (config_key) config_key, config_value
         FROM system_configs
        WHERE is_active = true AND config_key = ANY($1::text[])
        ORDER BY config_key, updated_at DESC`,
      [['data_retention_enabled', 'snapshot_retention_days', 'access_log_retention_days', 'audit_log_retention_days']],
    );
    const v = new Map(rows.map((r) => [r.config_key, r.config_value]));
    const num = (key: string, fallback: number, min: number) => {
      const n = Number(v.get(key));
      return Number.isInteger(n) && n >= min ? n : fallback;
    };
    return {
      enabled: v.get('data_retention_enabled') !== 'false',
      snapshotDays: num('snapshot_retention_days', 90, 7),
      accessLogDays: num('access_log_retention_days', 365, 30),
      auditLogDays: num(
        'audit_log_retention_days',
        Number(this.configService.get('AUDIT_LOG_RETENTION_DAYS', 365)) || 365,
        90,
      ),
    };
  }

  @Cron('30 4 * * *', { name: 'data-retention', timeZone: 'Asia/Ho_Chi_Minh' })
  async nightly(): Promise<void> {
    if (!this.configService.get<boolean>('SCHEDULER_ENABLED', true)) return;
    try {
      await this.run();
    } catch (e) {
      this.logger.error(`[data-retention] lỗi: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  async run(): Promise<RetentionRunResult | null> {
    if (this.running) return null;
    this.running = true;
    try {
      const policy = await this.loadPolicy();
      const result: RetentionRunResult = {
        policy, snapshots: 0, snapshotFileErrors: 0, deviceEvents: 0, gateLogs: 0,
        presenceEvents: 0, auditLogs: 0, timedOut: false,
      };
      if (!policy.enabled) return result;
      const deadline = Date.now() + TIME_BUDGET_MS;

      await this.purgeSnapshots(policy.snapshotDays, deadline, result);
      result.gateLogs = await this.deleteBatched(
        `DELETE FROM gate_access_logs WHERE id IN (
           SELECT id FROM gate_access_logs WHERE access_time < now() - make_interval(days => $1) LIMIT ${BATCH})`,
        policy.accessLogDays, deadline, result,
      );
      result.presenceEvents = await this.deleteBatched(
        `DELETE FROM zone_presence_events WHERE id IN (
           SELECT id FROM zone_presence_events WHERE event_time < now() - make_interval(days => $1) LIMIT ${BATCH})`,
        policy.accessLogDays, deadline, result,
      );
      // Sự kiện camera: giữ sự kiện đang là nguồn của cảnh báo chưa đóng.
      result.deviceEvents = await this.deleteBatched(
        `DELETE FROM iot_device_events WHERE id IN (
           SELECT e.id FROM iot_device_events e
            WHERE e.event_time < now() - make_interval(days => $1)
              AND NOT EXISTS (SELECT 1 FROM security_alerts a
                               WHERE a.source_event_id = e.id AND a.status <> 'resolved')
            LIMIT ${BATCH})`,
        policy.accessLogDays, deadline, result,
      );
      result.auditLogs = await this.deleteBatched(
        `DELETE FROM audit_logs WHERE id IN (
           SELECT id FROM audit_logs WHERE created_at < now() - make_interval(days => $1) LIMIT ${BATCH})`,
        policy.auditLogDays, deadline, result,
      );

      const total = result.snapshots + result.gateLogs + result.presenceEvents + result.deviceEvents + result.auditLogs;
      if (total > 0 || result.snapshotFileErrors > 0) {
        await this.dataSource.query(
          `INSERT INTO audit_logs (user_id, action_type, entity_type, entity_id, new_value_json, severity)
           VALUES (NULL, 'data_retention.purge', 'system', NULL, $1::jsonb, $2)`,
          [JSON.stringify(result), result.snapshotFileErrors > 0 ? 'warning' : 'info'],
        );
      }
      this.logger.log(
        `[data-retention] ảnh=${result.snapshots} sựKiện=${result.deviceEvents} cổng=${result.gateLogs} ` +
          `diChuyển=${result.presenceEvents} audit=${result.auditLogs}${result.timedOut ? ' (hết giờ, đêm sau làm tiếp)' : ''}`,
      );
      return result;
    } finally {
      this.running = false;
    }
  }

  private async purgeSnapshots(days: number, deadline: number, result: RetentionRunResult): Promise<void> {
    while (Date.now() < deadline) {
      const rows: Array<{ id: string; storage_key: string; storage_provider: string }> = await this.dataSource.query(
        `SELECT m.id, m.storage_key, m.storage_provider
           FROM media_files m
          WHERE m.related_entity_type = ANY($1::text[])
            AND m.uploaded_at < now() - make_interval(days => $2)
            AND NOT EXISTS (
                  SELECT 1 FROM iot_device_events e JOIN security_alerts a ON a.source_event_id = e.id
                   WHERE e.snapshot_file_id = m.id AND a.status <> 'resolved')
          LIMIT 500`,
        [SNAPSHOT_ENTITY_TYPES, days],
      );
      if (rows.length === 0) return;
      const removed: string[] = [];
      for (const m of rows) {
        try {
          if (m.storage_provider === StorageProvider.CLOUD_PROVIDER) await this.cloudinaryService.deleteImage(m.storage_key);
          else await this.storageService.deleteFile(m.storage_key);
          removed.push(m.id);
        } catch (e) {
          result.snapshotFileErrors++;
          this.logger.warn(`[data-retention] không xoá được ${m.storage_key}: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
      if (removed.length === 0) return; // toàn lỗi kho lưu trữ → dừng, đêm sau thử lại
      await this.dataSource.query(`DELETE FROM media_files WHERE id = ANY($1::uuid[])`, [removed]);
      result.snapshots += removed.length;
    }
    result.timedOut = true;
  }

  private async deleteBatched(sql: string, days: number, deadline: number, result: RetentionRunResult): Promise<number> {
    let total = 0;
    while (Date.now() < deadline) {
      const res: unknown = await this.dataSource.query(sql, [days]);
      const n = Array.isArray(res) && typeof res[1] === 'number' ? res[1] : 0;
      total += n;
      if (n < BATCH) return total;
    }
    result.timedOut = true;
    return total;
  }
}
