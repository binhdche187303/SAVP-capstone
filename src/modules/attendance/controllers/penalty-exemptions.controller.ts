import { Body, Controller, Get, Put, UseGuards, UsePipes, ValidationPipe } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard.js';
import { PermissionsGuard } from '../../auth/guards/permissions.guard.js';
import { RequirePermissions } from '../../auth/decorators/require-permissions.decorator.js';
import { CurrentUser } from '../../auth/decorators/current-user.decorator.js';
import { PenaltyExemptionsService } from '../services/penalty-exemptions.service.js';
import { UpdatePenaltyExemptionsDto } from '../dto/update-penalty-exemptions.dto.js';

@ApiTags('Attendance - Penalty Exemptions')
@ApiBearerAuth()
@Controller('attendance/penalty-exemptions')
@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequirePermissions('attendance.violation_rule.manage')
export class PenaltyExemptionsController {
  constructor(private readonly service: PenaltyExemptionsService) {}

  @Get()
  @ApiOperation({ summary: 'Miễn trừ điểm chuyên cần theo chức danh Ban Giám hiệu và theo người' })
  async get() {
    return { success: true, message: 'OK', data: await this.service.getConfig() };
  }

  @Put()
  @UsePipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }))
  @ApiOperation({ summary: 'Cập nhật miễn trừ điểm, tính lại điểm các cuộc họp đã qua' })
  async update(@Body() dto: UpdatePenaltyExemptionsDto, @CurrentUser() actor: { userId: string }) {
    const data = await this.service.updateConfig(dto, actor.userId);
    return { success: true, message: 'Đã lưu miễn trừ điểm', data };
  }
}
