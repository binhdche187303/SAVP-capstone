import {
  Injectable,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import { RedisService } from '../../redis/redis.service';
import { AuthAuditRepository } from '../repositories/auth-audit.repository';
import { AuthConfigService } from './auth-config.service';
import { Request } from 'express';

@Injectable()
export class LogoutService {
  private readonly logger = new Logger(LogoutService.name);

  constructor(
    private readonly redisService: RedisService,
    private readonly authAuditRepository: AuthAuditRepository,
    private readonly authConfigService: AuthConfigService,
  ) {}

  /**
   * Mã truy cập và mã gia hạn của một phiên dùng chung jti, nên phải chặn đến khi mã sống lâu hơn hết hạn.
   * Chỉ chặn theo mã truy cập thì vài giờ sau, mã gia hạn của phiên đã đăng xuất lại xin được mã mới.
   */
  async logout(jti: string, exp: number): Promise<void> {
    const ttlSeconds = Math.max(
      Math.ceil(exp - Date.now() / 1000),
      Number(this.authConfigService.getRefreshTokenTtlSeconds()),
    );
    try {
      await this.redisService.setWithTtl(`blacklist:${jti}`, '1', ttlSeconds);
    } catch (error) {
      this.logger.error(
        `Failed to blacklist token: ${error.message}`,
        error.stack,
      );
      throw new InternalServerErrorException(
        'Cannot process logout at the moment',
      );
    }
  }

  async logLogoutAudit(
    userId: string,
    jti: string,
    req: Request,
  ): Promise<void> {
    try {
      await this.authAuditRepository.logLogoutSuccess({
        userId,
        jti,
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
      });
    } catch (error) {
      this.logger.error(
        `Failed to insert audit log for logout: ${error.message}`,
        error.stack,
      );
    }
  }
}
