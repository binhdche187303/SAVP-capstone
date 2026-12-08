import { HttpException } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import { ExportRateLimitGuard } from './export-rate-limit.guard.js';

const ctx = (userId?: string) => {
  const res = { setHeader: jest.fn() };
  return {
    res,
    context: {
      switchToHttp: () => ({
        getRequest: () => ({ user: userId ? { userId } : undefined }),
        getResponse: () => res,
      }),
      getClass: () => ({ name: 'UsersController' }),
      getHandler: () => ({ name: 'exportUsers' }),
    } as unknown as ExecutionContext,
  };
};

describe('ExportRateLimitGuard', () => {
  const counts = new Map<string, number>();
  const redis = {
    incr: jest.fn((k: string) => {
      counts.set(k, (counts.get(k) ?? 0) + 1);
      return Promise.resolve(counts.get(k)!);
    }),
    expire: jest.fn(() => Promise.resolve()),
    ttl: jest.fn(() => Promise.resolve(1800)),
  };
  const config = { get: jest.fn(() => 2) };
  const guard = new ExportRateLimitGuard(redis as never, config as never);

  beforeEach(() => counts.clear());

  it('cho xuất trong giới hạn, chặn 429 khi vượt và báo Retry-After', async () => {
    const { context, res } = ctx('u1');
    await expect(guard.canActivate(context)).resolves.toBe(true);
    await expect(guard.canActivate(context)).resolves.toBe(true);
    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      HttpException,
    );
    expect(res.setHeader).toHaveBeenCalledWith('Retry-After', '1800');
    expect(redis.expire).toHaveBeenCalledWith(
      'export:rl:UsersController.exportUsers:u1',
      3600,
    );
  });

  it('Redis lỗi thì cho qua (không khóa chức năng)', async () => {
    redis.incr.mockRejectedValueOnce(new Error('down'));
    await expect(guard.canActivate(ctx('u2').context)).resolves.toBe(true);
  });
});
