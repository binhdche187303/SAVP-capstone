import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  Post,
  Req,
  ValidationPipe,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { UnlockLiveLinkDto } from '../dto/unlock-live-link.dto.js';
import { LiveShareService } from '../services/live-share.service.js';

/** Hai API công khai để mở link chia sẻ. Chống dò mật khẩu nằm trong LiveShareService.unlock. */
@ApiTags('Live cuộc họp')
@Controller('live-links')
export class LiveLinkController {
  constructor(private readonly shares: LiveShareService) {}

  @Get(':token')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Loại link và trạng thái cuộc họp' })
  async info(@Param('token') token: string) {
    return {
      success: true,
      message: 'Thông tin link',
      data: await this.shares.getLinkInfo(token),
    };
  }

  @Post(':token/unlock')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Mở link bằng mật khẩu' })
  async unlock(
    @Param('token') token: string,
    @Body(new ValidationPipe({ whitelist: true, transform: true }))
    dto: UnlockLiveLinkDto,
    @Req() req: Request,
  ) {
    return {
      success: true,
      message: 'Đã mở link',
      data: await this.shares.unlock(token, dto.password, req.ip),
    };
  }
}
