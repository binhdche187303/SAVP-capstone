import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuthModule } from '../auth/auth.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { VpdtApiClient } from './vpdt-api.client.js';
import { VpdtPublicApiGuard } from './vpdt-public-api.guard.js';
import { VpdtPublicController } from './vpdt-public.controller.js';
import { VpdtPublicService } from './vpdt-public.service.js';
import { VpdtSyncController } from './vpdt-sync.controller.js';
import { VpdtSyncStatusController } from './vpdt-sync-status.controller.js';
import { VpdtSyncScheduler } from './vpdt-sync.scheduler.js';
import { VPDT_API_CLIENT, VpdtSyncService } from './vpdt-sync.service.js';

/** Đồng bộ lịch cơ quan VPĐT → meetings + cổng JSON điểm danh cho VPĐT. */
@Module({
  imports: [AuthModule, NotificationsModule],
  controllers: [VpdtSyncStatusController, VpdtSyncController, VpdtPublicController],
  providers: [
    {
      provide: VPDT_API_CLIENT,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        new VpdtApiClient({
          baseUrl: config.get<string>('VPDT_BASE_URL', ''),
          token: config.get<string>('VPDT_API_TOKEN', ''),
          timeoutMs: Number(config.get('VPDT_API_TIMEOUT_MS', 30000)),
        }),
    },
    VpdtSyncService,
    VpdtSyncScheduler,
    VpdtPublicService,
    VpdtPublicApiGuard,
  ],
})
export class VpdtSyncModule {}
