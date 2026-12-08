import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import { NotificationType } from '../notifications/entities/notification.entity.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { FailureLatch, notifySystemAdmins } from '../notifications/notify-system-admins.js';
import { VpdtSyncService, type VpdtSyncResult } from './vpdt-sync.service.js';

/** Lượt rộng ban đêm: −30 → +60 ngày, chia 2 khúc vì mỗi lượt tối đa 62 ngày. */
export const VPDT_WIDE_DAYS_BACK = 30;
export const VPDT_WIDE_DAYS_AHEAD = 60;

/** yyyy-MM-dd theo giờ VN, lệch `days` ngày so với `now`. */
export function vnDay(now: Date, days: number): string {
  return new Date(now.getTime() + 7 * 3600_000 + days * 86400_000).toISOString().slice(0, 10);
}

/** Các khúc [from, to] của lượt rộng (mỗi khúc ≤ 45 ngày). */
export function wideChunksOf(now: Date): Array<{ from: string; to: string }> {
  const mid = Math.round((VPDT_WIDE_DAYS_AHEAD - VPDT_WIDE_DAYS_BACK) / 2);
  return [
    { from: vnDay(now, -VPDT_WIDE_DAYS_BACK), to: vnDay(now, mid) },
    { from: vnDay(now, mid), to: vnDay(now, VPDT_WIDE_DAYS_AHEAD) },
  ];
}

/**
 * Đồng bộ lịch VPĐT chạy ngầm:
 * - 15 phút/lần từ 06:00 đến 21:45 (−7/+14 ngày);
 * - 01:30 hằng đêm quét rộng −30/+60 ngày (bắt lịch cũ / lịch đặt xa).
 * Lỗi lần đầu (sau một lượt ổn) → thông báo SYSTEM_ADMIN.
 * Chỉ chạy khi SCHEDULER_ENABLED && SCHEDULER_VPDT_SYNC_ENABLED.
 */
@Injectable()
export class VpdtSyncScheduler {
  private readonly logger = new Logger(VpdtSyncScheduler.name);
  private readonly enabled: boolean;
  private readonly latch = new FailureLatch();

  constructor(
    config: ConfigService,
    private readonly sync: VpdtSyncService,
    private readonly dataSource: DataSource,
    private readonly notifications: NotificationsService,
  ) {
    const on = (k: string) => String(config.get(k, 'false')) === 'true';
    this.enabled = on('SCHEDULER_ENABLED') && on('SCHEDULER_VPDT_SYNC_ENABLED');
  }

  @Cron('*/15 6-21 * * *', { name: 'vpdt-sync', timeZone: 'Asia/Ho_Chi_Minh' })
  async tick(): Promise<void> {
    await this.runRanges([{}]);
  }

  @Cron('30 1 * * *', { name: 'vpdt-sync-wide', timeZone: 'Asia/Ho_Chi_Minh' })
  async wideTick(): Promise<void> {
    await this.runRanges(wideChunksOf(new Date()));
  }

  private async runRanges(ranges: Array<{ from?: string; to?: string }>): Promise<void> {
    if (!this.enabled || !this.sync.configured || this.sync.current) return;
    const errors: string[] = [];
    for (const range of ranges) {
      let r: VpdtSyncResult | null = null;
      try {
        r = await this.sync.run({ ...range, trigger: 'schedule' });
      } catch (e) {
        errors.push((e as Error).message);
        continue;
      }
      if (r.status === 'failed') errors.push(...r.errors.slice(0, 3));
    }
    if (!errors.length) {
      this.latch.ok();
      return;
    }
    this.logger.warn(`VPĐT sync tự động lỗi: ${errors.join(' | ')}`);
    if (!this.latch.fail()) return;
    await notifySystemAdmins(this.dataSource, this.notifications, {
      type: NotificationType.DATA_SYNC_FAILED,
      subject: 'Đồng bộ lịch VPĐT bị lỗi',
      content:
        `Lượt đồng bộ lịch Văn phòng điện tử tự động bị lỗi: ${errors[0]}. ` +
        'Hệ thống sẽ tự thử lại sau 15 phút; lịch họp có thể chưa cập nhật cho tới khi hết lỗi.',
      payload: { source: 'vpdt', errors: errors.slice(0, 5) },
    });
  }
}
