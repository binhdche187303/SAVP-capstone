import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UseGuards,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard.js';
import { PermissionsGuard } from '../../auth/guards/permissions.guard.js';
import {
  RequireAnyPermissions,
  RequirePermissions,
} from '../../auth/decorators/require-permissions.decorator.js';
import { ZoneTypesService } from '../services/zone-types.service.js';
import { CreateZoneTypeDto, UpdateZoneTypeDto } from '../dto/zone-type.dto.js';

const PIPE = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });

/** Danh mục loại khu vực (GET cho ai xem được khu vực; thêm/sửa/xoá theo quyền tạo/sửa/xoá khu vực). */
@Controller('zone-types')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class ZoneTypesController {
  constructor(private readonly service: ZoneTypesService) {}

  @Get()
  @RequireAnyPermissions('zones.zone.read', 'gate.access.monitor')
  async list() {
    return { success: true, message: 'Zone types retrieved', data: await this.service.list() };
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequirePermissions('zones.zone.create')
  @UsePipes(PIPE)
  async create(@Body() dto: CreateZoneTypeDto) {
    return { success: true, message: 'Zone type created', data: await this.service.create(dto) };
  }

  @Patch(':id')
  @RequirePermissions('zones.zone.update')
  @UsePipes(PIPE)
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateZoneTypeDto) {
    return { success: true, message: 'Zone type updated', data: await this.service.update(id, dto) };
  }

  @Delete(':id')
  @RequirePermissions('zones.zone.delete')
  async remove(@Param('id', ParseUUIDPipe) id: string) {
    await this.service.remove(id);
    return { success: true, message: 'Zone type deleted' };
  }
}
