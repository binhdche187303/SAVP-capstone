import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { returnedRows } from '../../common/utils/pg-result.util.js';
import { AuditLogSeverity } from '../administration/entities/audit-log.entity.js';
import { AuditLogsService } from '../administration/services/audit-logs.service.js';
import { UpdateEmptyRoomAlertConfigDto } from './update-empty-room-alert-config.dto.js';

const ENABLED_KEY = 'empty_room_alert.enabled';
const THRESHOLD_KEY = 'empty_room_alert.threshold_minutes';
const DEFAULT_THRESHOLD = 15;

export interface EmptyRoomAlertConfig {
  enabled: boolean;
  thresholdMinutes: number;
}

/** Cấu hình cảnh báo phòng chưa có người. Mặc định TẮT cho tới khi quản trị bật. */
@Injectable()
export class EmptyRoomAlertConfigService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly auditLogsService: AuditLogsService,
  ) {}

  async get(): Promise<EmptyRoomAlertConfig> {
    const rows: Array<{ config_key: string; config_value: string | null }> =
      await this.dataSource.query(
        `SELECT config_key, config_value FROM system_configs
          WHERE config_key = ANY($1::text[]) AND is_active = true`,
        [[ENABLED_KEY, THRESHOLD_KEY]],
      );
    const valueOf = (key: string) =>
      rows.find((r) => r.config_key === key)?.config_value;
    const minutes = Number(valueOf(THRESHOLD_KEY));
    return {
      enabled: valueOf(ENABLED_KEY) === 'true',
      thresholdMinutes:
        Number.isInteger(minutes) && minutes >= 1 ? minutes : DEFAULT_THRESHOLD,
    };
  }

  async update(
    dto: UpdateEmptyRoomAlertConfigDto,
    actorId: string | null,
  ): Promise<EmptyRoomAlertConfig> {
    const entries: Array<[string, string, string, string]> = [];
    if (dto.enabled !== undefined) {
      entries.push([
        ENABLED_KEY,
        String(dto.enabled),
        'boolean',
        'Bật/tắt cảnh báo phòng chưa có người (lịch VPĐT)',
      ]);
    }
    if (dto.thresholdMinutes !== undefined) {
      entries.push([
        THRESHOLD_KEY,
        String(dto.thresholdMinutes),
        'number',
        'Số phút sau giờ bắt đầu chưa có người dự thì cảnh báo',
      ]);
    }
    if (entries.length === 0) {
      throw new BadRequestException({
        code: 'NO_CONFIG_FIELDS',
        message: 'Cần ít nhất một giá trị cấu hình.',
      });
    }

    await this.dataSource.transaction(async (m) => {
      for (const [key, value, type, description] of entries) {
        const updated = returnedRows(
          await m.query(
            `UPDATE system_configs
                SET config_value = $2, version_no = version_no + 1, is_active = true,
                    updated_by = $3, updated_at = now()
              WHERE config_key = $1 RETURNING id`,
            [key, value, actorId],
          ),
        );
        if (updated.length === 0) {
          await m.query(
            `INSERT INTO system_configs
               (config_key, config_value, value_type, config_group, description, updated_by)
             VALUES ($1, $2, $3, 'empty_room_alert', $4, $5)`,
            [key, value, type, description, actorId],
          );
        }
      }
    });

    await this.auditLogsService.logAction({
      userId: actorId ?? undefined,
      actionType: 'empty_room_alert_config_update',
      entityType: 'system_configs',
      severity: AuditLogSeverity.WARNING,
      metadataJson: {
        changed: Object.fromEntries(entries.map(([k, v]) => [k, v])),
      },
    });
    return this.get();
  }
}
