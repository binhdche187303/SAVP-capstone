import { Controller, Get, HttpCode, HttpStatus, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { VpdtSyncService } from './vpdt-sync.service.js';

/** Nút "Tải lại" + "Lần cuối cập nhật" trên trang Lịch cá nhân — mọi người đã đăng nhập. */
const REFRESH_COOLDOWN_MS = 60_000;

@ApiTags('Meetings')
@Controller('vpdt-sync')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class VpdtSyncStatusController {
  constructor(private readonly sync: VpdtSyncService) {}

  private status() {
    const last = this.sync.history.find((r) => r.status !== 'failed') ?? null;
    return {
      configured: this.sync.configured,
      running: !!this.sync.current,
      lastSyncedAt: last?.finishedAt ?? null,
      lastFailed: this.sync.history[0]?.status === 'failed',
    };
  }

  @Get('status')
  @ApiOperation({ summary: 'Lần cuối đồng bộ VPĐT thành công' })
  getStatus() {
    return this.status();
  }

  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Đồng bộ VPĐT ngay (bỏ qua nếu vừa chạy < 60 giây)' })
  async refresh() {
    const s = this.status();
    const recent = s.lastSyncedAt && Date.now() - Date.parse(s.lastSyncedAt) < REFRESH_COOLDOWN_MS;
    if (s.configured && !s.running && !recent) {
      await this.sync.run({ trigger: 'manual' }).catch(() => undefined);
    }
    return this.status();
  }
}
