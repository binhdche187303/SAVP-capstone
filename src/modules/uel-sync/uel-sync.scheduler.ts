import { ConflictException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import { NotificationType } from '../notifications/entities/notification.entity.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { FailureLatch, notifySystemAdmins } from '../notifications/notify-system-admins.js';
import { runAllPlanOf, UelSyncSettingsService } from './uel-sync-settings.service.js';
import { UelSyncService } from './uel-sync.service.js';

export const UEL_SYNC_JOB = 'uel-sync-auto';
export const UEL_SYNC_TIMEZONE = 'Asia/Ho_Chi_Minh';

/**
 * Đồng bộ dữ liệu Đào tạo UEL chạy ngầm lúc 02:00 hằng ngày (cố định, không có trang cấu hình).
 * Mỗi lượt = "đồng bộ toàn bộ": lịch học từ hôm nay → hết năm học. Lỗi/thiếu bước → báo SYSTEM_ADMIN
 * (chỉ lần chuyển từ ổn sang lỗi). Server chỉ chạy khi SCHEDULER_ENABLED && SCHEDULER_UEL_SYNC_ENABLED.
 * KHÔNG ném lỗi ra cron.
 */
@Injectable()
export class UelSyncScheduler {
  private readonly logger = new Logger(UelSyncScheduler.name);
  readonly serverAllowed: boolean;
  private readonly latch = new FailureLatch();

  constructor(
    config: ConfigService,
    private readonly sync: UelSyncService,
    private readonly settings: UelSyncSettingsService,
    private readonly dataSource: DataSource,
    private readonly notifications: NotificationsService,
  ) {
    const on = (k: string, d: boolean) => String(config.get(k, d)) === 'true';
    this.serverAllowed = on('SCHEDULER_ENABLED', true) && on('SCHEDULER_UEL_SYNC_ENABLED', false);
  }

  @Cron('0 2 * * *', { name: UEL_SYNC_JOB, timeZone: UEL_SYNC_TIMEZONE })
  async tick(): Promise<void> {
    if (!this.serverAllowed) return;
    if (!this.sync.configured) {
      this.logger.warn('Bỏ qua đồng bộ UEL tự động: chưa cấu hình UEL_API_BASE_URL / UEL_API_KEY.');
      return;
    }
    let error: string | null = null;
    try {
      const run = await this.sync.startAll(runAllPlanOf(await this.settings.getSettings(), new Date()), {
        trigger: 'schedule',
      });
      // 'partial' cũng gồm lượt chỉ có bản ghi bỏ qua / cảnh báo dữ liệu (vd SV chưa có email):
      // đó là thiếu dữ liệu nguồn, không phải lỗi đồng bộ ⇒ chỉ báo khi có bước lỗi thật.
      const steps = (run?.results ?? []).filter((r) => r.error).map((r) => `${r.step}: ${r.error}`);
      if (steps.length > 0 || run?.status === 'failed') {
        error = steps.slice(0, 3).join('; ') || 'tất cả các bước đều lỗi';
      } else if (run?.status === 'partial') {
        this.logger.warn('Đồng bộ UEL tự động xong, có bản ghi bỏ qua/cảnh báo dữ liệu (xem lịch sử đồng bộ).');
      }
    } catch (e) {
      if (e instanceof ConflictException) {
        this.logger.warn('Bỏ qua đồng bộ UEL tự động: đang có lượt khác chạy.');
        return;
      }
      error = (e as Error).message;
    }
    if (!error) {
      this.latch.ok();
      return;
    }
    this.logger.error(`Đồng bộ UEL tự động lỗi: ${error}`);
    if (!this.latch.fail()) return;
    await notifySystemAdmins(this.dataSource, this.notifications, {
      type: NotificationType.DATA_SYNC_FAILED,
      subject: 'Đồng bộ dữ liệu Đào tạo UEL bị lỗi',
      content: `Lượt đồng bộ UEL lúc 02:00 bị lỗi: ${error}. Hệ thống sẽ tự chạy lại vào 02:00 hôm sau.`,
      payload: { source: 'uel', error },
    });
  }
}
