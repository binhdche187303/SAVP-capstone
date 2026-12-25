import { InternalServerErrorException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { LogoutService } from './logout.service';
import { RedisService } from '../../redis/redis.service';
import { AuthAuditRepository } from '../repositories/auth-audit.repository';
import { AuthConfigService } from './auth-config.service';
import { Request } from 'express';

const REFRESH_TTL = 7 * 24 * 3600;

describe('LogoutService', () => {
  let service: LogoutService;
  let redisService: { setWithTtl: jest.Mock };
  let authAuditRepository: { logLogoutSuccess: jest.Mock };

  beforeEach(async () => {
    redisService = { setWithTtl: jest.fn() };
    authAuditRepository = { logLogoutSuccess: jest.fn() };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        LogoutService,
        { provide: RedisService, useValue: redisService },
        { provide: AuthAuditRepository, useValue: authAuditRepository },
        {
          provide: AuthConfigService,
          useValue: { getRefreshTokenTtlSeconds: () => REFRESH_TTL },
        },
      ],
    }).compile();

    service = module.get<LogoutService>(LogoutService);
  });

  describe('logout', () => {
    // Mã gia hạn cùng jti với mã truy cập nhưng sống lâu hơn nhiều: chặn ngắn hơn thì phiên đã đăng xuất sống lại.
    it('chặn phiên đủ lâu để mã gia hạn cũng hết hạn', async () => {
      const exp = Math.floor(Date.now() / 1000) + 3600;

      await service.logout('some-jti', exp);

      expect(redisService.setWithTtl).toHaveBeenCalledWith(
        'blacklist:some-jti',
        '1',
        REFRESH_TTL,
      );
    });

    it('mã truy cập được cấu hình sống lâu hơn mã gia hạn thì chặn theo mã truy cập', async () => {
      const now = Date.now();
      jest.spyOn(Date, 'now').mockReturnValue(now);
      const exp = Math.floor(now / 1000) + REFRESH_TTL + 3600;

      await service.logout('some-jti', exp);

      expect(redisService.setWithTtl).toHaveBeenCalledWith(
        'blacklist:some-jti',
        '1',
        Math.ceil(exp - now / 1000),
      );
    });

    it('should throw InternalServerErrorException if cache set fails', async () => {
      const jti = 'some-jti';
      const exp = Math.floor(Date.now() / 1000) + 3600;

      redisService.setWithTtl.mockRejectedValue(new Error('Redis error'));

      await expect(service.logout(jti, exp)).rejects.toThrow(
        InternalServerErrorException,
      );
    });

    it('mã truy cập đã hết hạn vẫn chặn mã gia hạn cùng phiên', async () => {
      const exp = Math.floor(Date.now() / 1000) - 3600;

      await service.logout('some-jti', exp);

      expect(redisService.setWithTtl).toHaveBeenCalledWith(
        'blacklist:some-jti',
        '1',
        REFRESH_TTL,
      );
    });
  });

  describe('logLogoutAudit', () => {
    it('should call authAuditRepository.logLogoutSuccess', async () => {
      const userId = 'user-1';
      const jti = 'jti-1';
      const req = {
        ip: '127.0.0.1',
        headers: { 'user-agent': 'test-agent' },
      } as unknown as Request;

      await service.logLogoutAudit(userId, jti, req);

      expect(authAuditRepository.logLogoutSuccess).toHaveBeenCalledWith({
        userId,
        jti,
        ipAddress: '127.0.0.1',
        userAgent: 'test-agent',
      });
    });

    it('should not throw if authAuditRepository fails', async () => {
      authAuditRepository.logLogoutSuccess.mockRejectedValue(
        new Error('DB error'),
      );
      const req = { ip: '127.0.0.1', headers: {} } as unknown as Request;

      await expect(
        service.logLogoutAudit('user-1', 'jti-1', req),
      ).resolves.toBeUndefined();
    });
  });
});
