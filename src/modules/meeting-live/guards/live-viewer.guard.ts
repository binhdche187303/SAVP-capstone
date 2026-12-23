import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { RequestIdentityResolver } from '../../auth/services/request-identity.resolver.js';
import { liveError } from '../meeting-live.constants.js';
import type { LiveViewer } from '../meeting-live.types.js';
import { LiveShareService } from '../services/live-share.service.js';

export type LiveRequest = Request & { liveViewer: LiveViewer };

/**
 * Nhận diện người xem live: tài khoản SAVP hoặc token xem của link mật khẩu. Chỉ trả lời
 * "ai đang gọi"; được xem cuộc họp nào do LiveAccessService quyết định. Token xem KHÔNG được
 * gán vào request.user, nên không dùng được cho API nội bộ nào khác.
 */
@Injectable()
export class LiveViewerGuard implements CanActivate {
  constructor(
    private readonly identity: RequestIdentityResolver,
    private readonly shares: LiveShareService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<LiveRequest>();
    const userId = await this.identity.resolveUserId(request);
    if (userId) {
      request.liveViewer = { kind: 'user', userId };
      return true;
    }
    const header = request.headers.authorization ?? '';
    if (!header.startsWith('Bearer ')) {
      throw liveError(
        'LIVE_SESSION_INVALID',
        'Phiên xem không hợp lệ hoặc đã hết hạn',
      );
    }
    request.liveViewer = {
      kind: 'link',
      ...(await this.shares.verifyViewerToken(header.slice(7))),
    };
    return true;
  }
}
