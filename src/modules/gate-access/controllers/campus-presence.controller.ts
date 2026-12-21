import { Controller, Get, Query, UseGuards, UsePipes, ValidationPipe } from '@nestjs/common';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard.js';
import { PermissionsGuard } from '../../auth/guards/permissions.guard.js';
import { RequireAnyPermissions } from '../../auth/decorators/require-permissions.decorator.js';
import { CampusPresenceService } from '../services/campus-presence.service.js';
import { CampusPresenceQueryDto } from '../dto/campus-presence-query.dto.js';

/** GET /campus/presence?from=&to= — hiện diện khuôn viên theo mọi camera (trang Hiện diện khuôn viên). */
@Controller('campus')
export class CampusPresenceController {
  constructor(private readonly service: CampusPresenceService) {}

  @Get('presence')
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequireAnyPermissions('zones.gate_log.read', 'gate.access.read')
  @UsePipes(new ValidationPipe({ whitelist: true, transform: true }))
  async list(@Query() query: CampusPresenceQueryDto) {
    const data = await this.service.list(query.from, query.to);
    return { success: true, message: 'Campus presence retrieved', data };
  }
}
