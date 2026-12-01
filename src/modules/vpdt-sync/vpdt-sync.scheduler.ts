import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { VpdtSyncService } from './vpdt-sync.service.js';

/** Đồng bộ lịch VPĐT mỗi 30 phút (−7/+14 ngày). Chỉ chạy khi SCHEDULER_ENABLED && SCHEDULER_VPDT_SYNC_ENABLED. */
@Injectable()
export class VpdtSyncScheduler {
  private readonly logger = new Logger(VpdtSyncScheduler.name);
  private readonly enabled: boolean;

  constructor(
    config: ConfigService,
    private readonly sync: VpdtSyncService,
  ) {
    const on = (k: string) => String(config.get(k, 'false')) === 'true';
    this.enabled = on('SCHEDULER_ENABLED') && on('SCHEDULER_VPDT_SYNC_ENABLED');
  }

  @Cron('7,37 * * * *', { name: 'vpdt-sync', timeZone: 'Asia/Ho_Chi_Minh' })
  async tick(): Promise<void> {
    if (!this.enabled || !this.sync.configured || this.sync.current) return;
    try {
      await this.sync.run({ trigger: 'schedule' });
    } catch (e) {
      this.logger.warn(`VPĐT sync tự động lỗi: ${(e as Error).message}`);
    }
  }
}
