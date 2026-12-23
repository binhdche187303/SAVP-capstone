import { Injectable } from '@nestjs/common';
import { AuthzReadRepository } from '../../auth/repositories/authz-read.repository.js';
import { RedisService } from '../../redis/redis.service.js';
import {
  LIVE_CACHE_MS,
  liveError,
  liveRedisKey,
  MEETING_LIVE_MANAGE,
} from '../meeting-live.constants.js';
import { MeetingLiveRepository } from '../meeting-live.repository.js';
import type {
  LiveAccess,
  LiveMeeting,
  LiveViewer,
} from '../meeting-live.types.js';
import { endedError, liveWindow } from '../utils/live-window.util.js';

type Grant = Omit<LiveAccess, 'state'>;

const CACHE_MAX_ENTRIES = 5_000;

const forbidden = () =>
  liveError('LIVE_FORBIDDEN', 'Bạn không có trong danh sách được xem');

/**
 * Ai được xem / quản lý trang live của cuộc họp nào. Chạy ở MỌI request, kể cả từng đoạn
 * video, nên kết quả cho phép được giữ 5 giây; trạng thái theo giờ thì luôn tính lại.
 */
@Injectable()
export class LiveAccessService {
  private readonly cache = new Map<
    string,
    { at: number; meetingId: string; value: Promise<Grant> }
  >();

  constructor(
    private readonly repo: MeetingLiveRepository,
    private readonly authz: AuthzReadRepository,
    private readonly redis: RedisService,
  ) {}

  /** Có quyền với cuộc họp hay không, chưa xét đang họp hay đã hết. */
  async resolve(viewer: LiveViewer, meetingId: string): Promise<LiveAccess> {
    const grant = await this.grant(viewer, meetingId);
    return { ...grant, state: liveWindow(grant.meeting) };
  }

  /** Có quyền VÀ cuộc họp đang diễn ra. */
  async assertLive(viewer: LiveViewer, meetingId: string): Promise<LiveAccess> {
    const access = await this.resolve(viewer, meetingId);
    if (access.state === 'ended') throw endedError(access.meeting);
    if (access.state === 'upcoming') {
      throw liveError('LIVE_NOT_STARTED', 'Chưa đến giờ họp', {
        startTime: access.meeting.startTime.toISOString(),
      });
    }
    return access;
  }

  /** Quản trị hệ thống (mọi cuộc họp) hoặc chủ trì (cuộc họp của mình). */
  async resolveManage(userId: string, meetingId: string): Promise<LiveAccess> {
    const access = await this.resolve({ kind: 'user', userId }, meetingId);
    if (access.role !== 'manager' && access.role !== 'host') throw forbidden();
    return access;
  }

  /** Gọi sau khi tạo/thu hồi link để không phải chờ hết 5 giây. */
  invalidate(meetingId: string): void {
    for (const [key, entry] of this.cache) {
      if (entry.meetingId === meetingId) this.cache.delete(key);
    }
  }

  private grant(viewer: LiveViewer, meetingId: string): Promise<Grant> {
    const who =
      viewer.kind === 'user'
        ? `u:${viewer.userId}`
        : `l:${viewer.shareId}:${viewer.sessionId}`;
    const key = `${who}|${meetingId}`;
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < LIVE_CACHE_MS) return hit.value;

    if (this.cache.size >= CACHE_MAX_ENTRIES) this.cache.clear();
    const value =
      viewer.kind === 'user'
        ? this.grantUser(viewer.userId, meetingId)
        : this.grantLink(viewer.shareId, viewer.sessionId, meetingId);
    const entry = { at: Date.now(), meetingId, value };
    this.cache.set(key, entry);
    value.catch(() => {
      if (this.cache.get(key) === entry) this.cache.delete(key);
    });
    return value;
  }

  private async grantUser(userId: string, meetingId: string): Promise<Grant> {
    const meeting = await this.mustLoad(meetingId);
    // Khóa tài khoản có thu hồi token, nhưng bước đó bỏ qua lỗi Redis: hình phòng họp thì kiểm tra lại.
    if ((await this.repo.activeUsers([userId])).length === 0) throw forbidden();
    const { roles, permissions } =
      await this.authz.getEffectiveRolesAndPermissions(userId);
    if (permissions.includes(MEETING_LIVE_MANAGE)) {
      return { meeting, role: 'manager', shareId: null };
    }
    // Quản trị nghiệp vụ từng đặt họp giúp người khác: chỉ là người tạo thì không phải chủ trì.
    const createdForOther =
      meeting.hostId !== null && roles.includes('BUSINESS_ADMIN');
    if (
      meeting.hostId === userId ||
      (meeting.organizerId === userId && !createdForOther)
    ) {
      return { meeting, role: 'host', shareId: null };
    }
    const shareId = await this.repo.findRecipientShareId(userId, meetingId);
    if (!shareId) throw forbidden();
    return { meeting, role: 'recipient', shareId };
  }

  private async grantLink(
    shareId: string,
    sessionId: string,
    meetingId: string,
  ): Promise<Grant> {
    const share = await this.repo.findShareById(shareId);
    if (!share || share.revokedAt) {
      throw liveError('LIVE_LINK_REVOKED', 'Link đã bị thu hồi');
    }
    if (share.meetingId !== meetingId) throw forbidden();
    const current = await this.redis.get(liveRedisKey.session(shareId));
    if (current === null) {
      throw liveError('LIVE_SESSION_INVALID', 'Phiên xem đã hết hạn');
    }
    if (current !== sessionId) {
      throw liveError('LIVE_SESSION_REPLACED', 'Link vừa được mở ở nơi khác');
    }
    return { meeting: await this.mustLoad(meetingId), role: 'link', shareId };
  }

  private async mustLoad(meetingId: string): Promise<LiveMeeting> {
    const meeting = await this.repo.loadMeeting(meetingId);
    if (!meeting) throw forbidden();
    return meeting;
  }
}
