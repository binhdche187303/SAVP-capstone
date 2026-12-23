import {
  BadRequestException,
  Controller,
  Get,
  Header,
  HttpCode,
  Post,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AttendanceKioskRepository } from '../attendance-kiosk.repository.js';
import type { KioskRequest } from '../guards/kiosk.guard.js';
import { KioskGuard } from '../guards/kiosk.guard.js';
import { KioskScanService } from '../services/kiosk-scan.service.js';
import { openMeetings } from '../utils/open-meetings.util.js';

const MAX_IMAGE_BYTES = 1024 * 1024;
const isJpeg = (b: Buffer) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;

/** Hai API dành riêng cho máy đặt ở phòng họp, xác thực bằng link + khóa máy. */
@ApiTags('Máy điểm danh')
@UseGuards(KioskGuard)
@Controller('attendance-kiosk')
export class KioskDeviceController {
  constructor(
    private readonly repo: AttendanceKioskRepository,
    private readonly scanner: KioskScanService,
  ) {}

  @Get('state')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Lịch hôm nay của phòng đặt máy' })
  async state(@Req() req: KioskRequest) {
    const { roomId, roomName } = req.kiosk;
    const now = new Date();
    const meetings = roomId ? await this.repo.roomMeetings(roomId, now) : [];
    return {
      success: true,
      message: 'Lịch phòng họp',
      data: {
        roomName,
        now,
        openMeetingIds: openMeetings(meetings, now).map((m) => m.id),
        meetings,
      },
    };
  }

  @Post('scan')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @UseInterceptors(
    FileInterceptor('image', { limits: { fileSize: MAX_IMAGE_BYTES } }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Gửi ảnh khuôn mặt để điểm danh' })
  async scan(
    @Req() req: KioskRequest,
    @UploadedFile() file?: { buffer: Buffer },
  ) {
    if (!file || !isJpeg(file.buffer)) {
      throw new BadRequestException('Cần một ảnh JPEG');
    }
    return {
      success: true,
      message: 'Kết quả quét',
      data: await this.scanner.scan(req.kiosk, file.buffer),
    };
  }
}
