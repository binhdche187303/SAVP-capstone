import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { AdministrationModule } from '../administration/administration.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { HgvisionModule } from '../hgvision/hgvision.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { LiveLinkController } from './controllers/live-link.controller.js';
import { MeetingLiveController } from './controllers/meeting-live.controller.js';
import { LiveViewerGuard } from './guards/live-viewer.guard.js';
import { MeetingLiveRepository } from './meeting-live.repository.js';
import { LiveAccessService } from './services/live-access.service.js';
import { LiveCameraService } from './services/live-camera.service.js';
import { LiveShareService } from './services/live-share.service.js';
import { LiveSummaryService } from './services/live-summary.service.js';
import { LiveViewLogService } from './services/live-view-log.service.js';

/**
 * Trang live cuộc họp và link chia sẻ có hạn.
 * Thiết kế: docs/superpowers/specs/2026-12-23-live-meeting-share-design.md
 */
@Module({
  imports: [
    JwtModule.register({}),
    AuthModule,
    AdministrationModule,
    HgvisionModule,
    NotificationsModule,
  ],
  controllers: [MeetingLiveController, LiveLinkController],
  providers: [
    MeetingLiveRepository,
    LiveAccessService,
    LiveCameraService,
    LiveShareService,
    LiveSummaryService,
    LiveViewLogService,
    LiveViewerGuard,
  ],
})
export class MeetingLiveModule {}
