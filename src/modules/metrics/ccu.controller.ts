import {
  BadRequestException,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { PermissionsGuard } from '../auth/guards/permissions.guard.js';
import { RequirePermissions } from '../auth/decorators/require-permissions.decorator.js';
import { CcuService } from './ccu.service.js';
import type { CcuPoint, CcuSnapshot } from './ccu.service.js';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * `GET /api/v1/metrics/ccu` — CCU hiện tại + đỉnh trong ngày.
 * `GET /api/v1/metrics/ccu/history?date=YYYY-MM-DD` — chuỗi mẫu theo phút của 1 ngày.
 *
 * Chỉ người có quyền xem nhật ký hệ thống (`audit.system.read`).
 */
@ApiTags('Metrics')
@Controller('metrics/ccu')
@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequirePermissions('audit.system.read')
@ApiBearerAuth()
export class CcuController {
  constructor(private readonly ccuService: CcuService) {}

  @Get()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Số người dùng đồng thời hiện tại và đỉnh trong ngày',
  })
  getCurrent(): Promise<CcuSnapshot> {
    return this.ccuService.getSnapshot();
  }

  @Get('history')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Chuỗi mẫu CCU theo phút của một ngày (giữ 8 ngày)',
  })
  @ApiQuery({ name: 'date', required: true, example: '2026-12-09' })
  async getHistory(
    @Query('date') date: string,
  ): Promise<{ date: string; points: CcuPoint[] }> {
    if (!date || !DATE_RE.test(date)) {
      throw new BadRequestException('date phải có dạng YYYY-MM-DD');
    }
    return { date, points: await this.ccuService.getHistory(date) };
  }
}
