import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { AuthModule } from '../auth/auth.module.js';
import { CcuService } from './ccu.service.js';
import { CcuController } from './ccu.controller.js';
import { CcuActivityInterceptor } from './ccu-activity.interceptor.js';

/** MetricsModule — đo số người dùng đồng thời (CCU). Xem CcuService. */
@Module({
  imports: [ConfigModule, AuthModule],
  controllers: [CcuController],
  providers: [
    CcuService,
    { provide: APP_INTERCEPTOR, useClass: CcuActivityInterceptor },
  ],
  exports: [CcuService],
})
export class MetricsModule {}
