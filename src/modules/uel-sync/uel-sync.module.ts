import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { UelApiClient } from './uel-api.client.js';
import { UEL_API_CLIENT } from './uel-sync.constants.js';
import { UelSyncScheduler } from './uel-sync.scheduler.js';
import { UelSyncSettingsService } from './uel-sync-settings.service.js';
import { UelSyncService } from './uel-sync.service.js';

/**
 * UelSyncModule — đồng bộ đơn vị, cán bộ, SV, lớp HP, đăng ký, lịch học từ API Đào tạo UEL.
 * Chạy ngầm 02:00 hằng ngày (UelSyncScheduler); không còn API/trang quản trị.
 */
@Module({
  imports: [NotificationsModule],
  providers: [
    {
      provide: UEL_API_CLIENT,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        new UelApiClient({
          baseUrl: config.get<string>('UEL_API_BASE_URL', ''),
          projectCode: config.get<string>('UEL_API_PROJECT_CODE', 'uelapi'),
          apiKey: config.get<string>('UEL_API_KEY', ''),
          timeoutMs: config.get<number>('UEL_API_TIMEOUT_MS', 30000),
        }),
    },
    UelSyncService,
    UelSyncSettingsService,
    UelSyncScheduler,
  ],
  exports: [UelSyncService],
})
export class UelSyncModule {}
