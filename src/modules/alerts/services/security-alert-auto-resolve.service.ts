import { Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { SecurityAlertConfigService } from './security-alert-config.service.js';

interface IdRow {
  id: string;
}

export interface AutoResolveResult {
  scanned: number;
  resolved: number;
}

/** Mỗi lượt (5 phút) đóng tối đa bấy nhiêu, để lần bật đầu tiên không khóa bảng lâu. */
const BATCH_SIZE = 2000;

/**
 * SecurityAlertAutoResolveService — cron dọn dẹp ĐỘC LẬP, KHÔNG đụng
 * recordAlert()/dedupe (AlertsService). Bật/tắt và số giờ theo từng loại do khách
 * đặt ở màn Cài đặt (SecurityAlertConfigService). Mốc tính là lần tái phát cuối
 * COALESCE(last_seen_at, triggered_at) — KHÔNG dùng updated_at vì bị acknowledge()
 * làm nhiễu.
 *
 * UPDATE…RETURNING trực tiếp (KHÔNG qua AlertsService.resolve(), vốn chỉ cho phép
 * chuyển từ 'acknowledged') vì alert 'new' cũng phải tự đóng được.
 */
@Injectable()
export class SecurityAlertAutoResolveService {
  private readonly logger = new Logger(SecurityAlertAutoResolveService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly securityAlertConfigService: SecurityAlertConfigService,
  ) {}

  async autoResolveExpired(): Promise<AutoResolveResult> {
    const { value: enabled } =
      await this.securityAlertConfigService.getEffectiveAutoResolveEnabled();
    if (!enabled) return { scanned: 0, resolved: 0 };
    const hours = await this.securityAlertConfigService.getAutoResolveHours();

    const result: unknown = await this.dataSource.manager.query(
      `WITH rules AS (
         SELECT key AS alert_type, value::int AS hours
           FROM jsonb_each_text($1::jsonb)
          WHERE value::int > 0
       ), due AS (
         SELECT a.id, r.hours
           FROM security_alerts a
           LEFT JOIN rules r ON r.alert_type = a.alert_type
          WHERE a.status <> 'resolved'
            AND (
              COALESCE(a.last_seen_at, a.triggered_at) < NOW() - r.hours * INTERVAL '1 hour'
              -- device_error: offline chỉ ghi 1 lần lúc chuyển trạng thái nên không tính theo
              -- giờ; đóng khi mọi camera trong cảnh báo đã có kết nối lại.
              OR (
                a.alert_type = 'device_error'
                AND COALESCE(a.last_seen_at, a.triggered_at) < NOW() - INTERVAL '15 minutes'
                AND NOT EXISTS (
                  SELECT 1 FROM iot_devices d
                   WHERE d.status = 'offline'
                     AND (
                       d.id::text = a.payload_json->>'deviceId'
                       OR COALESCE(a.payload_json->'offlineDevices', '[]'::jsonb)
                          @> jsonb_build_array(jsonb_build_object('deviceId', d.id::text))
                     )
                )
              )
            )
          ORDER BY a.triggered_at
          LIMIT $2
          FOR UPDATE OF a SKIP LOCKED
       )
       UPDATE security_alerts s
          SET status = 'resolved',
              resolved_at = NOW(),
              resolution_note = COALESCE(
                'Tự động đóng do không tái phát trong ' || due.hours || ' giờ',
                'Tự động đóng do thiết bị đã kết nối lại')
         FROM due
        WHERE s.id = due.id
        RETURNING s.id`,
      [JSON.stringify(hours), BATCH_SIZE],
    );
    const n = this.rowsOf<IdRow>(result).length;
    return { scanned: n, resolved: n };
  }

  /** UPDATE…RETURNING qua TypeORM trả [rows,count]; SELECT/INSERT trả rows. */
  private rowsOf<T>(result: unknown): T[] {
    if (Array.isArray(result)) {
      const head: unknown = result[0];
      if (Array.isArray(head)) return head as T[];
      return result as T[];
    }
    return [];
  }
}
