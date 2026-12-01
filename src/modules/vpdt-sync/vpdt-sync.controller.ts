import { Body, Controller, Get, HttpCode, HttpStatus, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { PermissionsGuard } from '../auth/guards/permissions.guard.js';
import { RequirePermissions } from '../auth/decorators/require-permissions.decorator.js';
import { VpdtSyncService } from './vpdt-sync.service.js';

/** Quản trị đồng bộ lịch cơ quan VPĐT. */
@ApiTags('Administration')
@Controller('vpdt-sync')
@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequirePermissions('admin.manage_config')
@ApiBearerAuth()
export class VpdtSyncController {
  constructor(private readonly sync: VpdtSyncService) {}

  @Post('run')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Đồng bộ lịch VPĐT ngay (mặc định −7/+14 ngày)' })
  async run(@Body() body: { from?: string; to?: string } = {}) {
    const from = typeof body?.from === 'string' ? body.from : undefined;
    const to = typeof body?.to === 'string' ? body.to : undefined;
    return this.sync.run({ from, to, trigger: 'manual' });
  }

  @Get('runs')
  @ApiOperation({ summary: 'Trạng thái + 20 lượt đồng bộ VPĐT gần nhất' })
  runs() {
    return { configured: this.sync.configured, running: this.sync.current, history: this.sync.history };
  }
}
