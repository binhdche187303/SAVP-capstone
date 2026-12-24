import { AlertsModule } from '../alerts/alerts.module.js';
import { HgvisionPersonBlacklistSyncService } from './hgvision-person-blacklist-sync.service.js';
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { IvssModule } from '../ivss/ivss.module.js';
import { AnprModule } from '../anpr/anpr.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { HgvisionClient } from './hgvision.client.js';
import { HGVISION_CLIENT } from './hgvision.constants.js';
import { ZonesModule } from '../zones/zones.module.js';
import { HgvisionPollerService } from './hgvision-poller.service.js';
import { HgvisionGateHeadingService } from './hgvision-gate-heading.service.js';
import { HgvisionCountingPollerService } from './hgvision-counting-poller.service.js';
import { HgvisionEventMediaService } from './hgvision-event-media.service.js';
import { HgvisionCameraService } from './hgvision-camera.service.js';
import { HgvisionCameraImportService } from './hgvision-camera-import.service.js';
import { HgvisionCameraController } from './hgvision-camera.controller.js';
import { HgvisionSnapshotService } from './hgvision-snapshot.service.js';
import { HgvisionPlateSyncService } from './hgvision-plate-sync.service.js';
import { HgvisionPlateReconcileService } from './hgvision-plate-reconcile.service.js';
import { AccountsModule } from '../accounts/accounts.module.js';
import { HgvisionFaceSyncService } from './hgvision-face-sync.service.js';
import { NotificationsModule } from '../notifications/notifications.module.js';

/**
 * HgvisionModule — nguồn camera AI HGVision, chạy SONG SONG với IVSS.
 * Chọn nguồn bằng CAMERA_PROVIDER (ivss | hgvision, mặc định ivss).
 * Import IvssModule để lấy IVSS_EVENT_HANDLER (pipeline presence dùng chung) và
 * AnprModule để lấy VEHICLE_EVENT_HANDLER (pipeline biển số dùng chung).
 */
@Module({
  imports: [
    IvssModule,
    AnprModule,
    AuthModule,
    NotificationsModule,
    AccountsModule,
    AlertsModule,
    ZonesModule,
  ],
  controllers: [HgvisionCameraController],
  providers: [
    {
      provide: HGVISION_CLIENT,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        new HgvisionClient({
          baseUrl: config.get<string>('HGVISION_BASE_URL', ''),
          clientId: config.get<string>('HGVISION_CLIENT_ID', ''),
          clientSecret: config.get<string>('HGVISION_CLIENT_SECRET', ''),
          timeoutMs: config.get<number>('HGVISION_TIMEOUT_MS', 8000),
          hlsBaseUrl: config.get<string>('HGVISION_HLS_BASE_URL', ''),
          writeEnabled:
            String(config.get('HGVISION_WRITE_ENABLED', 'false')) === 'true',
        }),
    },
    HgvisionPollerService,
    HgvisionGateHeadingService,
    HgvisionCountingPollerService,
    HgvisionEventMediaService,
    HgvisionCameraService,
    HgvisionCameraImportService,
    HgvisionSnapshotService,
    HgvisionPlateSyncService,
    HgvisionPlateReconcileService,
    HgvisionFaceSyncService,
    HgvisionPersonBlacklistSyncService,
  ],
  exports: [HGVISION_CLIENT, HgvisionCameraService],
})
export class HgvisionModule {}
