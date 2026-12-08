import {
  ForbiddenException,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { randomUUID } from 'crypto';
import { RedisService } from '../../redis/redis.service';
import { AUTH_ERROR_CODES } from '../constants/auth-error-codes';
import { UsersAuthRepository } from '../repositories/users-auth.repository';
import { AuthConfigService } from './auth-config.service';
import { TokenService } from './token.service';

interface RefreshTokenPayload {
  sub: string;
  jti: string;
  exp: number;
  iat?: number;
}

export interface RefreshResult {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

/**
 * RefreshTokenService — BE-01 (PA-1: stateless JWT + rotation qua Redis blacklist).
 *
 * Khong dung bang user_sessions (dung schema v3.2 Compact). Login phat access+refresh
 * cung mot jti (login.service.ts) nen blacklist jti cu o buoc 5 khai tu luon access
 * token cu, dung y do rotation.
 *
 * Residual da chap nhan: neu Redis down thi refresh fail-closed (401) vi khong doc
 * duoc blacklist — chon fail-closed thay vi fail-open de khong mo duong replay token.
 */
@Injectable()
export class RefreshTokenService {
  private readonly logger = new Logger(RefreshTokenService.name);

  constructor(
    private readonly jwtService: JwtService,
    private readonly authConfigService: AuthConfigService,
    private readonly redisService: RedisService,
    private readonly usersAuthRepository: UsersAuthRepository,
    private readonly tokenService: TokenService,
  ) {}

  async refresh(refreshToken: string): Promise<RefreshResult> {
    let payload: RefreshTokenPayload;
    try {
      payload = await this.jwtService.verifyAsync<RefreshTokenPayload>(
        refreshToken,
        { secret: this.authConfigService.getRefreshTokenSecret() },
      );
    } catch {
      // Gop chung sai chu ky / het han / malformed — khong tiet lo ly do cu the (SEC-02).
      throw new UnauthorizedException({
        code: AUTH_ERROR_CODES.REFRESH_TOKEN_INVALID,
        message: 'Refresh token is invalid or expired.',
      });
    }

    const isRevoked = await this.redisService.exists(
      `blacklist:${payload.jti}`,
    );
    if (isRevoked) {
      throw new UnauthorizedException({
        code: AUTH_ERROR_CODES.REFRESH_TOKEN_REVOKED,
        message: 'Refresh token has been revoked.',
      });
    }

    // Đổi/đặt lại mật khẩu, xoá/khoá tài khoản ghi mốc auth:user:{id}:invalid_after.
    // JwtAuthGuard đã chặn access token cũ theo mốc này; refresh token cũng phải bị chặn,
    // nếu không kẻ giữ refresh token vẫn xin được access token MỚI sau khi nạn nhân đổi mật khẩu.
    const invalidAfter = await this.redisService.get(
      `auth:user:${payload.sub}:invalid_after`,
    );
    if (
      invalidAfter !== null &&
      typeof payload.iat === 'number' &&
      payload.iat * 1000 < parseInt(invalidAfter, 10)
    ) {
      throw new UnauthorizedException({
        code: AUTH_ERROR_CODES.REFRESH_TOKEN_REVOKED,
        message: 'Refresh token has been revoked.',
      });
    }

    const user = await this.usersAuthRepository.findById(payload.sub);
    if (!user) {
      // Khong phan biet "user khong ton tai" vs "user bi khoa" ra ngoai API (SEC-02).
      throw new UnauthorizedException({
        code: AUTH_ERROR_CODES.REFRESH_TOKEN_INVALID,
        message: 'Refresh token is invalid or expired.',
      });
    }

    if (
      user.accountExpiresAt &&
      user.accountExpiresAt.getTime() <= Date.now()
    ) {
      throw new ForbiddenException({
        code: AUTH_ERROR_CODES.AUTH_ACCOUNT_EXPIRED,
        message: 'Account has expired.',
      });
    }

    if (user.accountStatus !== 'active') {
      throw new UnauthorizedException({
        code: AUTH_ERROR_CODES.REFRESH_TOKEN_INVALID,
        message: 'Refresh token is invalid or expired.',
      });
    }

    // Thu hồi jti cũ NGUYÊN TỬ (SET NX): 2 request refresh đồng thời cùng 1 token
    // chỉ 1 bên thắng — bên còn lại bị coi là dùng lại token đã xoay vòng.
    const ttlMillis = payload.exp * 1000 - Date.now();
    if (ttlMillis > 0) {
      let claimed: boolean;
      try {
        claimed = await this.redisService.setNxWithTtl(
          `blacklist:${payload.jti}`,
          '1',
          Math.ceil(ttlMillis / 1000),
        );
      } catch (error) {
        this.logger.error(
          `Failed to blacklist old jti during refresh: ${(error as Error).message}`,
          (error as Error).stack,
        );
        throw new UnauthorizedException({
          code: AUTH_ERROR_CODES.REFRESH_TOKEN_INVALID,
          message: 'Cannot process refresh at the moment.',
        });
      }
      if (!claimed) {
        throw new UnauthorizedException({
          code: AUTH_ERROR_CODES.REFRESH_TOKEN_REVOKED,
          message: 'Refresh token has been revoked.',
        });
      }
    }

    const newJti = randomUUID();
    const [newAccessToken, newRefreshToken] = await Promise.all([
      this.tokenService.generateAccessToken({
        sub: user.id,
        jti: newJti,
        email: user.email,
      }),
      this.tokenService.generateRefreshToken({ sub: user.id, jti: newJti }),
    ]);

    return {
      accessToken: newAccessToken,
      refreshToken: newRefreshToken,
      expiresIn: this.authConfigService.getAccessTokenTtlSeconds(),
    };
  }
}
