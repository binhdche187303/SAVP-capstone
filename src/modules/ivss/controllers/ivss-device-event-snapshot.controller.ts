import {
  Controller,
  Get,
  Param,
  Query,
  ParseUUIDPipe,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { PermissionsGuard } from '../../auth/guards/permissions.guard.js';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard.js';
import { RequireAnyPermissions } from '../../auth/decorators/require-permissions.decorator.js';
import { CurrentUser } from '../../auth/decorators/current-user.decorator.js';
import { DeviceEventSnapshotService } from '../services/device-event-snapshot.service.js';
import { contentDisposition } from '../../../common/utils/filename.util.js';

/**
 * IvssDeviceEventSnapshotController (F-F fix) — TÁCH RIÊNG khỏi
 * IvssRoomAccessController để route ảnh snapshot dùng
 * (lịch sử: từng dùng guard nhận `?token=`; nay chỉ JwtAuthGuard + header Bearer —
 * được header Authorization) mà KHÔNG đụng 2 route accessLogAll/accessLog (vẫn
 * JwtAuthGuard gốc, chỉ chấp header — 0 thay đổi, xem git diff
 * ivss-room-access.controller.ts).
 *
 * Cùng path (`ivss/device-events/:eventId/snapshot`) như bản gốc trong IvssRoomAccessController.
 * `ivss.access_log.read`: người xem nhật ký camera. `ivss.snapshot.read.self`: nhân viên, giảng viên
 * xem ảnh của chính mình (service kiểm tra chủ nhân) mà không đọc được nhật ký của người khác.
 */
@ApiTags('IVSS - Device Event Snapshot')
@Controller('ivss/device-events')
@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequireAnyPermissions('ivss.access_log.read', 'ivss.snapshot.read.self')
export class IvssDeviceEventSnapshotController {
  constructor(
    private readonly deviceEventSnapshotService: DeviceEventSnapshotService,
  ) {}

  @Get(':eventId/snapshot')
  @ApiOperation({
    summary:
      'Lấy ảnh snapshot của 1 sự kiện thiết bị (khuôn mặt/xe) — người xem nhật ký xem mọi ảnh, người khác chỉ xem ảnh của mình; token qua header Authorization',
  })
  async snapshot(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @CurrentUser() currentUser: { userId: string },
    @Res() res: Response,
    @Query('type') type?: string,
  ) {
    const snapshot = await this.deviceEventSnapshotService.getSnapshot(
      eventId,
      currentUser.userId,
      type === 'plate' ? 'plate' : type === 'body' ? 'body' : 'full',
    );
    // Ảnh HGVision: cho trình duyệt cache để mở lại không gọi HGVision lần nữa.
    res.setHeader(
      'Cache-Control',
      snapshot.remote ? 'private, max-age=3600' : 'private, max-age=300',
    );
    res.setHeader('Content-Type', snapshot.mimeType);
    res.setHeader('Content-Disposition', contentDisposition('inline', snapshot.fileName));
    res.send(snapshot.buffer);
  }
}
