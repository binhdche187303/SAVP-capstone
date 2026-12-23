import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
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
import { StorageService } from '../../storage/storage.service.js';
import { ATTENDANCE_KIOSK_MANAGE } from '../attendance-kiosk.constants.js';
import { AttendanceKioskRepository } from '../attendance-kiosk.repository.js';
import {
  CreateKioskDto,
  KioskScansQueryDto,
  MoveKioskDto,
} from '../dto/kiosk-admin.dto.js';
import { KioskAdminService } from '../services/kiosk-admin.service.js';

const pipe = new ValidationPipe({ whitelist: true, transform: true });
const ok = <T>(message: string, data: T) => ({ success: true, message, data });
type Actor = { userId: string };

/** Quản trị nghiệp vụ quản lý máy điểm danh. */
@ApiTags('Máy điểm danh')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequirePermissions(ATTENDANCE_KIOSK_MANAGE)
@Controller('attendance-kiosks')
export class KioskAdminController {
  constructor(
    private readonly kiosks: KioskAdminService,
    private readonly repo: AttendanceKioskRepository,
    private readonly storage: StorageService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Danh sách máy' })
  async list() {
    return ok('Danh sách máy điểm danh', await this.kiosks.list());
  }

  @Post()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Tạo máy; chuỗi link chỉ trả về một lần' })
  async create(@CurrentUser() user: Actor, @Body(pipe) dto: CreateKioskDto) {
    const { name, roomId } = dto;
    return ok(
      'Đã tạo máy',
      await this.kiosks.create(user.userId, { name, roomId }),
    );
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Đổi phòng đặt máy' })
  async move(
    @CurrentUser() user: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(pipe) dto: MoveKioskDto,
  ) {
    await this.kiosks.move(user.userId, id, dto.roomId);
    return ok('Đã đổi phòng', null);
  }

  @Post(':id/renew')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Tạo lại link; link và máy cũ hết hiệu lực' })
  async renew(
    @CurrentUser() user: Actor,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return ok('Đã tạo lại link', await this.kiosks.renew(user.userId, id));
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Thu hồi máy' })
  async revoke(
    @CurrentUser() user: Actor,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    await this.kiosks.revoke(user.userId, id);
    return ok('Đã thu hồi máy', null);
  }

  @Get(':id/scans')
  @ApiOperation({ summary: 'Các lượt điểm danh qua máy trong một ngày' })
  async scans(
    @Param('id', ParseUUIDPipe) id: string,
    @Query(pipe) query: KioskScansQueryDto,
  ) {
    return ok('Lượt điểm danh', await this.repo.scans(id, query.date));
  }

  @Get('scans/:scanId/photo')
  @ApiOperation({ summary: 'Ảnh chụp lúc quét' })
  async photo(
    @Param('scanId', ParseUUIDPipe) scanId: string,
    @Res() res: Response,
  ) {
    const key = await this.repo.scanPhotoKey(scanId);
    const image = key
      ? await this.storage.downloadFile(key).catch(() => null)
      : null;
    if (!image) throw new NotFoundException('Ảnh không còn trên hệ thống');
    res.set({ 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' });
    res.end(image);
  }
}
