import { Module } from '@nestjs/common';
import { AdministrationModule } from '../administration/administration.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { HgvisionModule } from '../hgvision/hgvision.module.js';
import { StorageModule } from '../storage/storage.module.js';
import { WebsocketModule } from '../websocket/websocket.module.js';
import { AttendanceKioskRepository } from './attendance-kiosk.repository.js';
import { KioskAdminController } from './controllers/kiosk-admin.controller.js';
import { KioskDeviceController } from './controllers/kiosk-device.controller.js';
import { KioskGuard } from './guards/kiosk.guard.js';
import { KioskAdminService } from './services/kiosk-admin.service.js';
import { KioskScanService } from './services/kiosk-scan.service.js';

/**
 * Máy điểm danh đặt tại phòng họp.
 * Thiết kế: docs/superpowers/specs/2026-12-23-attendance-kiosk-design.md
 */
@Module({
  imports: [
    AuthModule,
    AdministrationModule,
    HgvisionModule,
    StorageModule,
    WebsocketModule,
  ],
  controllers: [KioskAdminController, KioskDeviceController],
  providers: [
    AttendanceKioskRepository,
    KioskAdminService,
    KioskScanService,
    KioskGuard,
  ],
})
export class AttendanceKioskModule {}
