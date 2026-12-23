import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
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
import type { KioskInput } from '../attendance-kiosk.types.js';
import { KioskScansQueryDto, SaveKioskDto } from '../dto/kiosk-admin.dto.js';
import { KioskAdminService } from '../services/kiosk-admin.service.js';

const pipe = new ValidationPipe({ whitelist: true, transform: true });
const ok = <T>(message: string, data: T) => ({ success: true, message, data });
type Actor = { userId: string };
const inputOf = ({ name, roomId, note }: SaveKioskDto): KioskInput => ({
  name,
  roomId,
  note: note ?? null,
});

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
  async create(@CurrentUser() user: Actor, @Body(pipe) dto: SaveKioskDto) {
    return ok(
      'Đã tạo máy',
      await this.kiosks.create(user.userId, inputOf(dto)),
    );
  }

  @Patch(':id')
  @ApiOperation({
    summary: 'Sửa tên, phòng, ghi chú; link và máy đang dùng giữ nguyên',
  })
  async update(
    @CurrentUser() user: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(pipe) dto: SaveKioskDto,
  ) {
    await this.kiosks.update(user.userId, id, inputOf(dto));
    return ok('Đã lưu', null);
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

  // Không dùng DELETE: DELETE :id là thu hồi, trang web bản cũ còn mở vẫn gọi nó.
  @Post(':id/remove')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Bỏ máy khỏi danh sách; lịch sử điểm danh và ảnh vẫn giữ',
  })
  async remove(
    @CurrentUser() user: Actor,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    await this.kiosks.remove(user.userId, id);
    return ok('Đã xóa máy', null);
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
