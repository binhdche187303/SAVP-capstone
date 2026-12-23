import type { ExecutionContext } from '@nestjs/common';
import type { RequestIdentityResolver } from '../../auth/services/request-identity.resolver.js';
import { liveError } from '../meeting-live.constants.js';
import type { LiveShareService } from '../services/live-share.service.js';
import { LiveViewerGuard } from './live-viewer.guard.js';

const run = async (authorization?: string) => {
  const request: Record<string, unknown> = { headers: { authorization } };
  const guard = new LiveViewerGuard(
    {
      resolveUserId: () =>
        Promise.resolve(authorization === 'Bearer jwt-nhan-vien' ? 'u1' : null),
    } as unknown as RequestIdentityResolver,
    {
      verifyViewerToken: (t: string) =>
        t === 'token-xem'
          ? Promise.resolve({ shareId: 's1', sessionId: 'sid1' })
          : Promise.reject(liveError('LIVE_SESSION_INVALID', 'x')),
    } as unknown as LiveShareService,
  );
  await guard.canActivate({
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext);
  return request;
};

describe('LiveViewerGuard', () => {
  it('nhận tài khoản SAVP', async () =>
    expect((await run('Bearer jwt-nhan-vien')).liveViewer).toEqual({
      kind: 'user',
      userId: 'u1',
    }));

  it('nhận token xem nhưng không biến thành người dùng nội bộ', async () => {
    const req = await run('Bearer token-xem');
    expect(req.liveViewer).toEqual({
      kind: 'link',
      shareId: 's1',
      sessionId: 'sid1',
    });
    expect(req.user).toBeUndefined();
  });

  it.each([undefined, 'Bearer rac', 'Basic token-xem'])(
    'từ chối %p',
    async (h) =>
      expect(run(h)).rejects.toMatchObject({
        status: 401,
        response: { error: { code: 'LIVE_SESSION_INVALID' } },
      }),
  );
});
