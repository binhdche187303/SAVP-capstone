import {
  Body,
  Controller,
  Get,
  Put,
  Req,
  UseGuards,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { RequirePermissions } from '../auth/decorators/require-permissions.decorator.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { PermissionsGuard } from '../auth/guards/permissions.guard.js';
import { EmptyRoomAlertConfigService } from './empty-room-alert-config.service.js';
import { UpdateEmptyRoomAlertConfigDto } from './update-empty-room-alert-config.dto.js';

@ApiTags('Rooms - Empty Room Alert')
@Controller('empty-room-alert-config')
@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequirePermissions('room.noshow.configure')
export class EmptyRoomAlertConfigController {
  constructor(private readonly service: EmptyRoomAlertConfigService) {}

  @Get()
  @ApiOperation({ summary: 'Xem cấu hình cảnh báo phòng chưa có người' })
  async get() {
    return {
      success: true,
      message: 'Empty room alert config retrieved',
      data: await this.service.get(),
    };
  }

  @Put()
  @UsePipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  )
  @ApiOperation({ summary: 'Cập nhật cấu hình cảnh báo phòng chưa có người' })
  async update(
    @Body() dto: UpdateEmptyRoomAlertConfigDto,
    @Req() req: { user?: { userId?: string; sub?: string } },
  ) {
    const actorId = req.user?.userId ?? req.user?.sub ?? null;
    return {
      success: true,
      message: 'Empty room alert config updated',
      data: await this.service.update(dto, actorId),
    };
  }
}
