import { Injectable, Logger, BadRequestException } from '@nestjs/common';
import { DataSource, Repository } from 'typeorm';
import { ConfigService } from '@nestjs/config';
import {
  SystemConfigEntity,
  SystemConfigValueType,
} from '../../administration/entities/system-config.entity.js';
import { AuditLogsService } from '../../administration/services/audit-logs.service.js';
import { AuditLogSeverity } from '../../administration/entities/audit-log.entity.js';

const CONFIG_KEY = 'security_alerts.auto_resolve_timeout_minutes';
const CONFIG_ENV = 'SECURITY_ALERTS_AUTO_RESOLVE_TIMEOUT_MINUTES';
const CONFIG_DEFAULT = 15;
const CONFIG_MIN = 1;

/**
 * [FIX 2026-08-11] Chống thổi phồng `occurrence_count`/`occurrences` khi CÙNG userId
 * kích hoạt lặp lại trong thời gian ngắn (camera bắn nhiều `appear` gần-trùng-giờ cho 1
 * lần đứng yên — xem AlertsService.bumpOccurrence()). Namespace RIÊNG với
 * `no_show.presence_*` (rooms module) dù cùng đơn vị giây — khác domain nghiệp vụ, không
 * dùng chung theo đúng bài học đã rút ra (mixing config field giữa 2 domain từng gây bug
 * production ở no-show). `min: 0` = tắt debounce (mọi occurrence đều append).
 */
const DEBOUNCE_CONFIG_KEY = 'security_alerts.occurrence_debounce_seconds';
const DEBOUNCE_CONFIG_ENV = 'SECURITY_ALERT_OCCURRENCE_DEBOUNCE_SECONDS';
const DEBOUNCE_CONFIG_DEFAULT = 5;
const DEBOUNCE_CONFIG_MIN = 0;

/** getDebounceSeconds() bị gọi ở MỖI lần cộng dồn alert → cache; update() xóa ngay. */
const DEBOUNCE_CACHE_MS = 60_000;

/** Khách tự cấu hình trên màn Cài đặt: bật/tắt tự đóng + số giờ riêng cho từng loại. */
const ENABLED_CONFIG_KEY = 'security_alerts.auto_resolve_enabled';
const ENABLED_CONFIG_ENV = 'SCHEDULER_SECURITY_ALERT_AUTO_RESOLVE_ENABLED';
const HOURS_CONFIG_KEY = 'security_alerts.auto_resolve_hours';
const HOURS_MAX = 8760;

/**
 * Số giờ không tái phát thì tự đóng; 0 = không tự đóng, phải có người xử lý.
 * device_error, device_maintenance không nằm ở đây: đóng khi thiết bị có kết nối lại.
 */
export const DEFAULT_AUTO_RESOLVE_HOURS: Readonly<Record<string, number>> = {
  unknown_vehicle: 168,
  vehicle_unauthorized: 168,
  stranger: 24,
  crowd: 24,
  intrusion: 24,
  person_watchlist_match: 0,
  vehicle_control_match: 0,
  visitor_overstay: 0,
  visitor_must_leave: 0,
  visitor_zone_violation: 0,
};

const isValidHours = (v: unknown): v is number =>
  Number.isInteger(v) && (v as number) >= 0 && (v as number) <= HOURS_MAX;

export interface SecurityAlertConfigView {
  autoResolveTimeoutMinutes: { value: number; source: string };
  occurrenceDebounceSeconds: { value: number; source: string };
  autoResolveEnabled: { value: boolean; source: string };
  autoResolveHours: Record<string, number>;
}

export interface UpdateSecurityAlertConfigInput {
  autoResolveEnabled?: boolean;
  autoResolveHours?: Record<string, number>;
  /** Số phút chung cũ — còn nhận để tương thích, tác vụ tự đóng không dùng nữa. */
  autoResolveTimeoutMinutes?: number;
  occurrenceDebounceSeconds?: number;
}

/**
 * SecurityAlertConfigService — đọc/ghi ngưỡng auto-resolve alert vào
 * system_configs. Mirror NoShowConfigService (rooms module).
 *
 * Whitelist key (không cho ghi key tùy ý). Precedence đọc:
 * system_configs → env → default (15 phút — an toàn, không quá ngắn gây tách
 * vụ ảo, không quá dài gây gộp nhầm).
 */
@Injectable()
export class SecurityAlertConfigService {
  private readonly logger = new Logger(SecurityAlertConfigService.name);
  private debounceCache: { value: number; expiresAt: number } | null = null;

  constructor(
    private readonly dataSource: DataSource,
    private readonly configService: ConfigService,
    private readonly auditLogsService: AuditLogsService,
  ) {}

  /** Đọc giá trị hiệu lực theo precedence system_configs → env → default. */
  async getEffectiveTimeoutMinutes(): Promise<{
    value: number;
    source: 'system_configs' | 'env' | 'default';
  }> {
    const repo = this.dataSource.getRepository(SystemConfigEntity);
    const row = await repo.findOne({
      where: { configKey: CONFIG_KEY, isActive: true },
    });
    if (row?.configValue != null) {
      const n = parseInt(row.configValue, 10);
      if (Number.isInteger(n) && n >= CONFIG_MIN) {
        return { value: n, source: 'system_configs' };
      }
    }
    const envVal = this.configService.get<number>(CONFIG_ENV);
    if (envVal != null) {
      const n = Number(envVal);
      if (Number.isInteger(n) && n >= CONFIG_MIN)
        return { value: n, source: 'env' };
    }
    return { value: CONFIG_DEFAULT, source: 'default' };
  }

  /** Mirror getEffectiveTimeoutMinutes() — cùng precedence, key/env/default/min riêng. */
  async getEffectiveDebounceSeconds(): Promise<{
    value: number;
    source: 'system_configs' | 'env' | 'default';
  }> {
    const repo = this.dataSource.getRepository(SystemConfigEntity);
    const row = await repo.findOne({
      where: { configKey: DEBOUNCE_CONFIG_KEY, isActive: true },
    });
    if (row?.configValue != null) {
      const n = parseInt(row.configValue, 10);
      if (Number.isInteger(n) && n >= DEBOUNCE_CONFIG_MIN) {
        return { value: n, source: 'system_configs' };
      }
    }
    const envVal = this.configService.get<number>(DEBOUNCE_CONFIG_ENV);
    if (envVal != null) {
      const n = Number(envVal);
      if (Number.isInteger(n) && n >= DEBOUNCE_CONFIG_MIN)
        return { value: n, source: 'env' };
    }
    return { value: DEBOUNCE_CONFIG_DEFAULT, source: 'default' };
  }

  /** Tắt toàn bộ tác vụ nền thì mọi cấu hình tự đóng đều không có tác dụng. */
  isSchedulerActive(): boolean {
    return this.configService.get<boolean>('SCHEDULER_ENABLED', true) === true;
  }

  /** Bật/tắt tự đóng: màn hình → cờ .env cũ (khi chưa lưu lần nào) → tắt. */
  async getEffectiveAutoResolveEnabled(): Promise<{
    value: boolean;
    source: 'system_configs' | 'env' | 'default';
  }> {
    const row = await this.dataSource
      .getRepository(SystemConfigEntity)
      .findOne({ where: { configKey: ENABLED_CONFIG_KEY, isActive: true } });
    if (row?.configValue != null) {
      return { value: row.configValue === 'true', source: 'system_configs' };
    }
    if (this.configService.get<boolean>(ENABLED_CONFIG_ENV) === true) {
      return { value: true, source: 'env' };
    }
    return { value: false, source: 'default' };
  }

  /** Số giờ tự đóng theo loại; giá trị thiếu/hỏng dùng mặc định của loại đó. */
  async getAutoResolveHours(): Promise<Record<string, number>> {
    const row = await this.dataSource
      .getRepository(SystemConfigEntity)
      .findOne({ where: { configKey: HOURS_CONFIG_KEY, isActive: true } });
    let saved: Record<string, unknown> = {};
    try {
      saved = (JSON.parse(row?.configValue ?? '{}') ?? {}) as typeof saved;
    } catch {
      this.logger.warn(`${HOURS_CONFIG_KEY} không phải JSON — dùng mặc định.`);
    }
    return Object.fromEntries(
      Object.entries(DEFAULT_AUTO_RESOLVE_HOURS).map(([type, fallback]) => [
        type,
        isValidHours(saved[type]) ? saved[type] : fallback,
      ]),
    );
  }

  /** GET API. */
  async getAll(): Promise<SecurityAlertConfigView> {
    const [
      autoResolveTimeoutMinutes,
      occurrenceDebounceSeconds,
      autoResolveEnabled,
      autoResolveHours,
    ] = await Promise.all([
      this.getEffectiveTimeoutMinutes(),
      this.getEffectiveDebounceSeconds(),
      this.getEffectiveAutoResolveEnabled(),
      this.getAutoResolveHours(),
    ]);
    return {
      autoResolveTimeoutMinutes,
      occurrenceDebounceSeconds,
      autoResolveEnabled,
      autoResolveHours,
    };
  }

  /** Đọc gọn dạng number (cron dùng). */
  async getTimeoutMinutes(): Promise<number> {
    const { value } = await this.getEffectiveTimeoutMinutes();
    return value;
  }

  /** Đọc gọn dạng number (AlertsService.bumpOccurrence() dùng). */
  async getDebounceSeconds(): Promise<number> {
    const now = Date.now();
    if (this.debounceCache && this.debounceCache.expiresAt > now) {
      return this.debounceCache.value;
    }
    const { value } = await this.getEffectiveDebounceSeconds();
    this.debounceCache = { value, expiresAt: now + DEBOUNCE_CACHE_MS };
    return value;
  }

  /** PUT API: upsert ≥1 key. version_no++ khi update. */
  async update(
    input: UpdateSecurityAlertConfigInput,
    adminId: string | null,
  ): Promise<SecurityAlertConfigView> {
    if (Object.values(input).every((v) => v === undefined)) {
      throw new BadRequestException({
        code: 'NO_CONFIG_FIELDS',
        message: 'At least one config field is required.',
      });
    }
    // Kiểm tra trước khi ghi bất kỳ khóa nào.
    for (const [type, hours] of Object.entries(input.autoResolveHours ?? {})) {
      if (
        !Object.hasOwn(DEFAULT_AUTO_RESOLVE_HOURS, type) ||
        !isValidHours(hours)
      ) {
        throw new BadRequestException({
          code: 'INVALID_CONFIG_VALUE',
          message: `${HOURS_CONFIG_KEY}: "${type}" must be a known alert type with an integer from 0 to ${HOURS_MAX}.`,
        });
      }
    }

    const repo = this.dataSource.getRepository(SystemConfigEntity);
    const changed: Record<string, unknown> = {};

    if (input.autoResolveEnabled !== undefined) {
      const val = input.autoResolveEnabled;
      await this.upsertConfig(
        repo,
        ENABLED_CONFIG_KEY,
        String(val),
        adminId,
        SystemConfigValueType.BOOLEAN,
      );
      changed[ENABLED_CONFIG_KEY] = val;
    }

    if (input.autoResolveHours !== undefined) {
      const val = {
        ...(await this.getAutoResolveHours()),
        ...input.autoResolveHours,
      };
      await this.upsertConfig(
        repo,
        HOURS_CONFIG_KEY,
        JSON.stringify(val),
        adminId,
        SystemConfigValueType.JSON,
      );
      changed[HOURS_CONFIG_KEY] = val;
    }

    if (input.autoResolveTimeoutMinutes !== undefined) {
      const val = input.autoResolveTimeoutMinutes;
      if (!Number.isInteger(val) || val < CONFIG_MIN) {
        throw new BadRequestException({
          code: 'INVALID_CONFIG_VALUE',
          message: `${CONFIG_KEY} must be an integer >= ${CONFIG_MIN}.`,
        });
      }
      await this.upsertConfig(repo, CONFIG_KEY, val, adminId);
      changed[CONFIG_KEY] = val;
    }

    if (input.occurrenceDebounceSeconds !== undefined) {
      const val = input.occurrenceDebounceSeconds;
      if (!Number.isInteger(val) || val < DEBOUNCE_CONFIG_MIN) {
        throw new BadRequestException({
          code: 'INVALID_CONFIG_VALUE',
          message: `${DEBOUNCE_CONFIG_KEY} must be an integer >= ${DEBOUNCE_CONFIG_MIN}.`,
        });
      }
      await this.upsertConfig(repo, DEBOUNCE_CONFIG_KEY, val, adminId);
      this.debounceCache = null;
      changed[DEBOUNCE_CONFIG_KEY] = val;
    }

    await this.auditLogsService.logAction({
      userId: adminId ?? undefined,
      actionType: 'security_alert_config_update',
      entityType: 'system_configs',
      severity: AuditLogSeverity.WARNING,
      metadataJson: { changed },
    });

    return this.getAll();
  }

  /** Upsert dùng chung cho mọi key. */
  private async upsertConfig(
    repo: Repository<SystemConfigEntity>,
    key: string,
    val: number | string,
    adminId: string | null,
    valueType = SystemConfigValueType.NUMBER,
  ): Promise<void> {
    const existing = await repo.findOne({ where: { configKey: key } });
    if (existing) {
      existing.configValue = String(val);
      existing.valueType = valueType;
      existing.configGroup = 'security_alerts';
      existing.isActive = true;
      existing.updatedBy = adminId;
      existing.versionNo = (existing.versionNo ?? 1) + 1;
      await repo.save(existing);
    } else {
      await repo.save(
        repo.create({
          configKey: key,
          configValue: String(val),
          valueType,
          configGroup: 'security_alerts',
          isSensitive: false,
          isActive: true,
          versionNo: 1,
          updatedBy: adminId,
        }),
      );
    }
  }
}
