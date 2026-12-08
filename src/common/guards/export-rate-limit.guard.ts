import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import { RedisService } from '../../modules/redis/redis.service.js';

const WINDOW_SECONDS = 3600;
const DEFAULT_LIMIT_PER_HOUR = 10;

/**
 * Giới hạn số lần xuất dữ liệu nhạy cảm (danh sách người dùng, nhật ký hệ thống) theo TÀI KHOẢN:
 * mặc định 10 lần/giờ cho mỗi route (`EXPORT_RATE_LIMIT_PER_HOUR`). Tài khoản bị chiếm cũng không tải hàng loạt được.
 * Đặt SAU JwtAuthGuard (cần request.user). Redis lỗi → cho qua, ghi cảnh báo (không khóa chức năng vì sự cố hạ tầng).
 */
@Injectable()
export class ExportRateLimitGuard implements CanActivate {
  private readonly logger = new Logger(ExportRateLimitGuard.name);

  constructor(
    private readonly redis: RedisService,
    private readonly config: ConfigService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();
    const userId = (req['user'] as { userId?: string } | undefined)?.userId;
    if (!userId) return true; // JwtAuthGuard đã chặn request chưa đăng nhập.

    const limit =
      Number(
        this.config.get('EXPORT_RATE_LIMIT_PER_HOUR', DEFAULT_LIMIT_PER_HOUR),
      ) || DEFAULT_LIMIT_PER_HOUR;
    const route = `${context.getClass().name}.${context.getHandler().name}`;
    const key = `export:rl:${route}:${userId}`;

    try {
      const count = await this.redis.incr(key);
      if (count === 1) await this.redis.expire(key, WINDOW_SECONDS);
      if (count > limit) {
        const ttl = await this.redis.ttl(key);
        res.setHeader('Retry-After', String(ttl > 0 ? ttl : WINDOW_SECONDS));
        throw new HttpException(
          {
            success: false,
            message: `Bạn đã xuất dữ liệu quá ${limit} lần trong 1 giờ. Vui lòng thử lại sau.`,
            error: { code: 'RATE_LIMITED', details: {} },
          },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
    } catch (e) {
      if (e instanceof HttpException) throw e;
      this.logger.warn(
        `Export rate limit bỏ qua do Redis lỗi: ${e instanceof Error ? e.message : 'unknown'}`,
      );
    }
    return true;
  }
}
