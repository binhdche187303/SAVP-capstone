import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { EmptyRoomAlertConfigController } from './empty-room-alert-config.controller.js';
import { EmptyRoomAlertConfigService } from './empty-room-alert-config.service.js';
import { EmptyRoomAlertService } from './empty-room-alert.service.js';

/** Cảnh báo phòng chưa có người cho lịch VPĐT; cron nằm ở SchedulerModule. */
@Module({
  imports: [AuthModule, NotificationsModule],
  controllers: [EmptyRoomAlertConfigController],
  providers: [EmptyRoomAlertConfigService, EmptyRoomAlertService],
  exports: [EmptyRoomAlertService],
})
export class EmptyRoomAlertModule {}
