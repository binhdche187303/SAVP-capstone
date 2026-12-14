import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Patch,
  Post,
  UseGuards,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard.js';
import { PermissionsGuard } from '../../auth/guards/permissions.guard.js';
import { RequirePermissions } from '../../auth/decorators/require-permissions.decorator.js';
import { CurrentUser } from '../../auth/decorators/current-user.decorator.js';
import { UiAppearanceConfigService } from '../services/ui-appearance-config.service.js';
import { UpdateUiAppearanceConfigDto } from '../dto/ui-appearance-config.dto.js';

@ApiTags('Administration - UI Appearance')
@Controller()
@UsePipes(
  new ValidationPipe({
    whitelist: true,
    transform: true,
    forbidNonWhitelisted: true,
  }),
)
export class UiAppearanceConfigController {
  constructor(private readonly service: UiAppearanceConfigService) {}

  @Get('public/ui-config')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Lấy cấu hình giao diện công khai (Branding, Header, Footer, Login)',
  })
  async getPublic() {
    const data = await this.service.get();
    return {
      success: true,
      message: 'Lấy cấu hình giao diện thành công',
      data,
    };
  }

  @Patch('system-configurations/ui-appearance')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions('admin.manage_config')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Cập nhật cấu hình giao diện (System Admin)',
  })
  async update(
    @Body() dto: UpdateUiAppearanceConfigDto,
    @CurrentUser() user: { userId: string },
  ) {
    const data = await this.service.update(dto, user.userId);
    return {
      success: true,
      message: 'Đã lưu cấu hình giao diện',
      data,
    };
  }

  @Post('system-configurations/ui-appearance/reset')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions('admin.manage_config')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Khôi phục cấu hình giao diện về mặc định (System Admin)',
  })
  async reset(@CurrentUser() user: { userId: string }) {
    const data = await this.service.reset(user.userId);
    return {
      success: true,
      message: 'Đã khôi phục cấu hình giao diện về mặc định',
      data,
    };
  }
}
