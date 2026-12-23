import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
  ValidationPipe,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { CurrentUser } from '../../auth/decorators/current-user.decorator.js';
import { RequirePermissions } from '../../auth/decorators/require-permissions.decorator.js';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard.js';
import { PermissionsGuard } from '../../auth/guards/permissions.guard.js';
import type { LiveMediaFile } from '../../hgvision/hgvision-camera.service.js';
import { CreateLiveSharesDto } from '../dto/create-live-shares.dto.js';
import type { LiveRequest } from '../guards/live-viewer.guard.js';
import { LiveViewerGuard } from '../guards/live-viewer.guard.js';
import { MEETING_LIVE_MANAGE } from '../meeting-live.constants.js';
import { MeetingLiveRepository } from '../meeting-live.repository.js';
import { LiveAccessService } from '../services/live-access.service.js';
import { LiveCameraService } from '../services/live-camera.service.js';
import { LiveShareService } from '../services/live-share.service.js';
import { LiveSummaryService } from '../services/live-summary.service.js';
import { LiveViewLogService } from '../services/live-view-log.service.js';
import { isCancelled, liveWindow } from '../utils/live-window.util.js';

const bodyPipe = new ValidationPipe({ whitelist: true, transform: true });
const ok = <T>(message: string, data: T) => ({ success: true, message, data });

/**
 * Trang live cuộc họp. Các API xem (summary, cameras, video) nhận cả tài khoản SAVP lẫn token
 * xem của link mật khẩu và kiểm tra lại quyền + giờ họp ở mọi request, kể cả từng đoạn video.
 */
@ApiTags('Live cuộc họp')
@ApiBearerAuth()
@Controller('meeting-live')
export class MeetingLiveController {
  constructor(
    private readonly access: LiveAccessService,
    private readonly shares: LiveShareService,
    private readonly cameras: LiveCameraService,
    private readonly summaries: LiveSummaryService,
    private readonly viewLog: LiveViewLogService,
    private readonly repo: MeetingLiveRepository,
  ) {}

  @Get('active')
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions(MEETING_LIVE_MANAGE)
  @ApiOperation({ summary: 'Các cuộc họp đang diễn ra' })
  async active() {
    const rows = (await this.repo.activeMeetings()).filter(
      (m) => liveWindow(m) === 'live',
    );
    const counts = await this.summaries.countArrived(rows.map((m) => m.id));
    return ok(
      'Cuộc họp đang diễn ra',
      rows.map((m) => ({
        meetingId: m.id,
        title: m.title,
        roomName: m.roomName,
        startTime: m.startTime,
        endTime: m.endTime,
        hostName: m.hostName,
        ...(counts.get(m.id) ?? { arrived: 0, total: 0 }),
        hasCamera: m.hasCamera,
      })),
    );
  }

  @Get(':meetingId/access')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Người gọi được làm gì với trang live cuộc họp' })
  async getAccess(
    @Param('meetingId', ParseUUIDPipe) meetingId: string,
    @CurrentUser() user: { userId: string },
  ) {
    try {
      const { meeting, role, state } = await this.access.resolve(
        { kind: 'user', userId: user.userId },
        meetingId,
      );
      return ok('Quyền xem live', {
        state,
        cancelled: isCancelled(meeting),
        hasCamera: await this.cameras.hasCamera(meeting.roomId),
        canView: true,
        canShareAccount: role === 'manager' || role === 'host',
        canSharePassword: role === 'manager',
      });
    } catch (e) {
      if (!(e instanceof HttpException && e.getStatus() === 403)) throw e;
      return ok('Quyền xem live', {
        state: null,
        cancelled: false,
        hasCamera: false,
        canView: false,
        canShareAccount: false,
        canSharePassword: false,
      });
    }
  }

  @Get(':meetingId/summary')
  @UseGuards(LiveViewerGuard)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Số người đã đến, đang có mặt, đã rời phòng' })
  async summary(
    @Param('meetingId', ParseUUIDPipe) meetingId: string,
    @Req() req: LiveRequest,
  ) {
    const access = await this.access.assertLive(req.liveViewer, meetingId);
    void this.viewLog.touch(
      access,
      req.liveViewer,
      req.ip,
      req.headers['user-agent'],
    );
    return ok('Số liệu cuộc họp', await this.summaries.get(access.meeting));
  }

  @Get(':meetingId/cameras')
  @UseGuards(LiveViewerGuard)
  @ApiOperation({ summary: 'Camera phục vụ phòng họp' })
  async listCameras(
    @Param('meetingId', ParseUUIDPipe) meetingId: string,
    @Req() req: LiveRequest,
  ) {
    const { meeting } = await this.access.assertLive(req.liveViewer, meetingId);
    return ok('Camera của cuộc họp', await this.cameras.list(meeting));
  }

  @Get(':meetingId/cameras/:deviceId/index.m3u8')
  @UseGuards(LiveViewerGuard)
  @ApiOperation({ summary: 'Playlist HLS của một camera trong phòng họp' })
  async playlist(
    @Param('meetingId', ParseUUIDPipe) meetingId: string,
    @Param('deviceId', ParseUUIDPipe) deviceId: string,
    @Req() req: LiveRequest,
    @Res() res: Response,
  ): Promise<void> {
    const { meeting } = await this.access.assertLive(req.liveViewer, meetingId);
    sendMedia(res, await this.cameras.playlist(meeting, deviceId));
  }

  @Get(':meetingId/cameras/:deviceId/segment')
  @UseGuards(LiveViewerGuard)
  @ApiOperation({ summary: 'Đoạn video HLS của một camera trong phòng họp' })
  async segment(
    @Param('meetingId', ParseUUIDPipe) meetingId: string,
    @Param('deviceId', ParseUUIDPipe) deviceId: string,
    @Query('path') path: unknown,
    @Req() req: LiveRequest,
    @Res() res: Response,
  ): Promise<void> {
    const { meeting } = await this.access.assertLive(req.liveViewer, meetingId);
    sendMedia(
      res,
      await this.cameras.segment(
        meeting,
        deviceId,
        typeof path === 'string' ? path : '',
      ),
    );
  }

  @Post(':meetingId/shares')
  @UseGuards(JwtAuthGuard)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Tạo link xem live. Chuỗi link và mật khẩu chỉ trả về một lần.',
  })
  async createShares(
    @Param('meetingId', ParseUUIDPipe) meetingId: string,
    @Body(bodyPipe) dto: CreateLiveSharesDto,
    @CurrentUser() user: { userId: string },
  ) {
    return ok(
      'Đã tạo link',
      await this.shares.create(user.userId, meetingId, dto),
    );
  }

  @Get(':meetingId/shares')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Các link đã tạo của cuộc họp' })
  async listShares(
    @Param('meetingId', ParseUUIDPipe) meetingId: string,
    @CurrentUser() user: { userId: string },
  ) {
    return ok('Link đã tạo', await this.shares.list(user.userId, meetingId));
  }

  @Delete(':meetingId/shares/:shareId')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Thu hồi link' })
  async revokeShare(
    @Param('meetingId', ParseUUIDPipe) meetingId: string,
    @Param('shareId', ParseUUIDPipe) shareId: string,
    @CurrentUser() user: { userId: string },
  ) {
    await this.shares.revoke(user.userId, meetingId, shareId);
    return ok('Đã thu hồi link', null);
  }
}

function sendMedia(res: Response, file: LiveMediaFile): void {
  res
    .status(file.status)
    .set({
      'Content-Type': file.contentType,
      'Cache-Control': 'private, no-store',
    })
    .send(file.body);
}
