import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';

/** Cổng JSON cho VPĐT: header `X-API-Key` = VPDT_PUBLIC_API_KEY (không dùng JWT người dùng). */
@Injectable()
export class VpdtPublicApiGuard implements CanActivate {
  private readonly key: Buffer | null;

  constructor(config: ConfigService) {
    const k = config.get<string>('VPDT_PUBLIC_API_KEY', '');
    this.key = k ? Buffer.from(k) : null;
  }

  canActivate(ctx: ExecutionContext): boolean {
    if (!this.key) {
      throw new UnauthorizedException({ message: 'Cổng VPĐT chưa được cấu hình', error: 'VPDT_API_NOT_CONFIGURED' });
    }
    const got = ctx.switchToHttp().getRequest<Request>().headers['x-api-key'];
    const buf = Buffer.from(typeof got === 'string' ? got : '');
    if (buf.length !== this.key.length || !timingSafeEqual(buf, this.key)) {
      throw new UnauthorizedException({ message: 'Thiếu hoặc sai X-API-Key', error: 'INVALID_API_KEY' });
    }
    return true;
  }
}
