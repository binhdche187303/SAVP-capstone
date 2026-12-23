import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { randomUUID } from 'crypto';
import { AuditLogSeverity } from '../../administration/entities/audit-log.entity.js';
import { AuditLogsService } from '../../administration/services/audit-logs.service.js';
import {
  NotificationChannel,
  NotificationType,
} from '../../notifications/entities/notification.entity.js';
import { NotificationsService } from '../../notifications/notifications.service.js';
import { RedisService } from '../../redis/redis.service.js';
import type { CreateLiveSharesDto } from '../dto/create-live-shares.dto.js';
import { liveError, liveRedisKey } from '../meeting-live.constants.js';
import {
  MeetingLiveRepository,
  NewShare,
  ShareRow,
} from '../meeting-live.repository.js';
import type {
  LiveMeeting,
  LiveShare,
  LiveShareKind,
  LiveState,
} from '../meeting-live.types.js';
import {
  generateLinkPassword,
  generateLinkToken,
  hashLinkToken,
  LINK_TOKEN_REGEX,
} from '../utils/live-secret.util.js';
import {
  endedError,
  isCancelled,
  liveWindow,
} from '../utils/live-window.util.js';
import { LiveAccessService } from './live-access.service.js';

const TOKEN_TYPE = 'meeting_live';
/** Chặn trên tuyệt đối; hết họp hay thu hồi thì bị chặn sớm hơn ở LiveAccessService. */
const SESSION_TTL_SECONDS = 12 * 3600;
const BCRYPT_ROUNDS = 10;
const MAX_FAILS_PER_LINK = 5;
const MAX_FAILS_PER_IP = 30;
const LOCK_SECONDS = 15 * 60;

export interface CreatedShare {
  id: string;
  kind: LiveShareKind;
  recipients: string[];
  /** Chuỗi link và mật khẩu gốc chỉ có ở phản hồi này, không lưu ở đâu. */
  token: string;
  password: string | null;
}

export interface LinkInfo {
  kind: LiveShareKind;
  state: LiveState;
  meetingId: string;
  meetingTitle: string;
  startTime: string;
  cancelled: boolean;
  recipientName: string | null;
}

/** Một lỗi chung cho mọi link không dùng được, để không dò được link nào từng tồn tại. */
const invalidLink = () =>
  liveError('LIVE_LINK_INVALID', 'Link không hợp lệ hoặc đã hết hạn');
const blocked = () =>
  liveError(
    'LIVE_UNLOCK_BLOCKED',
    'Nhập sai quá nhiều lần. Thử lại sau 15 phút',
  );

@Injectable()
export class LiveShareService {
  private readonly logger = new Logger(LiveShareService.name);

  constructor(
    private readonly repo: MeetingLiveRepository,
    private readonly access: LiveAccessService,
    private readonly redis: RedisService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    private readonly audit: AuditLogsService,
    private readonly notifications: NotificationsService,
  ) {}

  async create(
    userId: string,
    meetingId: string,
    dto: CreateLiveSharesDto,
  ): Promise<CreatedShare[]> {
    const { meeting, role } = await this.access.resolveManage(
      userId,
      meetingId,
    );
    if (liveWindow(meeting) === 'ended') throw endedError(meeting);
    if (!meeting.roomId) {
      throw liveError('LIVE_NO_ROOM', 'Cuộc họp chưa gắn phòng có camera');
    }

    let drafts: Omit<CreatedShare, 'id'>[];
    if (dto.kind === 'password') {
      if (role !== 'manager') {
        throw liveError(
          'LIVE_FORBIDDEN',
          'Chỉ quản trị nghiệp vụ được tạo link kèm mật khẩu',
        );
      }
      if (!this.secret()) {
        throw liveError(
          'LIVE_PASSWORD_LINK_NOT_CONFIGURED',
          'Máy chủ chưa cấu hình link kèm mật khẩu',
        );
      }
      drafts = dto.recipientNames!.map((name) => ({
        kind: 'password',
        recipients: [name],
        token: generateLinkToken(),
        password: generateLinkPassword(),
      }));
    } else {
      const users = await this.repo.activeUsers(dto.userIds!);
      const names = new Map(users.map((u) => [u.id, u.fullName]));
      if (dto.userIds!.some((id) => !names.has(id))) {
        throw new BadRequestException(
          'Có tài khoản không tồn tại hoặc đã bị khóa trong danh sách',
        );
      }
      const partners = users.filter((u) => u.isPartner);
      if (partners.length > 0) {
        const partnerNames = partners.map((u) => u.fullName);
        throw liveError(
          'LIVE_PARTNER_NOT_ALLOWED',
          `Tài khoản đối tác không xem được trang này: ${partnerNames.join(', ')}. Hãy nhờ quản trị nghiệp vụ tạo link kèm mật khẩu`,
          { names: partnerNames },
        );
      }
      drafts = [
        {
          kind: 'account',
          recipients: dto.userIds!.map((id) => names.get(id)!),
          token: generateLinkToken(),
          password: null,
        },
      ];
    }

    const rows: NewShare[] = await Promise.all(
      drafts.map(async (s) => ({
        meetingId,
        kind: s.kind,
        tokenHash: hashLinkToken(s.token),
        passwordHash: s.password
          ? await bcrypt.hash(s.password, BCRYPT_ROUNDS)
          : null,
        recipientName: s.kind === 'password' ? s.recipients[0] : null,
        createdBy: userId,
        userIds: s.kind === 'account' ? dto.userIds! : [],
      })),
    );
    const ids = await this.repo.createShares(rows);
    this.access.invalidate(meetingId);
    for (const [i, s] of drafts.entries()) {
      await this.log('live_share_created', ids[i], {
        userId,
        meetingId,
        kind: s.kind,
        recipients: s.recipients,
      });
    }
    if (dto.kind === 'account')
      await this.notify(userId, meeting, dto.userIds!);
    return drafts.map((s, i) => ({ id: ids[i], ...s }));
  }

  /** Báo trên web để người được chia sẻ tự mở, không cần chờ gửi link. Không đưa chuỗi link vào đây. */
  private async notify(
    createdBy: string,
    meeting: LiveMeeting,
    userIds: string[],
  ): Promise<void> {
    const tz = { timeZone: 'Asia/Ho_Chi_Minh' };
    const hm = (at: Date) =>
      at.toLocaleTimeString('vi-VN', {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
        ...tz,
      });
    const day = meeting.startTime.toLocaleDateString('en-GB', tz);
    const when = `${hm(meeting.startTime)}-${hm(meeting.endTime)} ${day}`;
    try {
      await this.notifications.createNotification({
        notificationType: NotificationType.MEETING_LIVE_SHARED,
        channel: NotificationChannel.IN_APP,
        subject: 'Bạn được mời xem trực tiếp cuộc họp',
        content: [`${meeting.title}, ${when}`, meeting.roomName]
          .filter(Boolean)
          .join(', '),
        relatedEntityType: 'meeting',
        relatedEntityId: meeting.id,
        recipientScope: 'user_list',
        recipientUserIds: userIds,
        createdBy,
      });
    } catch (e) {
      this.logger.warn(
        `Không báo được cho người xem live: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  /** Chủ trì cũng thấy link mật khẩu (tên người nhận, giờ xem) để biết ai đã xem; chỉ quản trị thu hồi được. */
  async list(userId: string, meetingId: string): Promise<ShareRow[]> {
    await this.access.resolveManage(userId, meetingId);
    return this.repo.listShares(meetingId);
  }

  async revoke(
    userId: string,
    meetingId: string,
    shareId: string,
  ): Promise<void> {
    const { role } = await this.access.resolveManage(userId, meetingId);
    const share = await this.repo.findShareById(shareId);
    if (
      !share ||
      share.meetingId !== meetingId ||
      (share.kind === 'password' && role !== 'manager')
    ) {
      throw invalidLink();
    }
    if (share.revokedAt) return;
    await this.repo.revokeShare(shareId, userId);
    this.access.invalidate(meetingId);
    await this.log('live_share_revoked', shareId, {
      userId,
      meetingId,
      kind: share.kind,
    });
  }

  async getLinkInfo(token: string): Promise<LinkInfo> {
    const { share, meeting } = await this.openLink(token);
    return {
      kind: share.kind,
      state: liveWindow(meeting),
      meetingId: meeting.id,
      meetingTitle: meeting.title,
      startTime: meeting.startTime.toISOString(),
      cancelled: isCancelled(meeting),
      recipientName: share.recipientName,
    };
  }

  /**
   * Đúng mật khẩu thì cấp phiên xem mới; phiên cũ của CHÍNH link đó ngừng dùng được. Ai có cả
   * link lẫn mật khẩu đều vào được, nhưng mỗi link chỉ một nơi xem: người vào sau thay người trước.
   */
  async unlock(
    token: string,
    password: string,
    ip: string | undefined,
  ): Promise<{ viewerToken: string; meetingId: string }> {
    const { share, meeting } = await this.openLink(token);
    if (share.kind !== 'password' || !share.passwordHash) throw invalidLink();
    const state = liveWindow(meeting);
    if (state === 'ended') throw endedError(meeting);
    if (state === 'upcoming') {
      throw liveError('LIVE_NOT_STARTED', 'Chưa đến giờ họp', {
        startTime: meeting.startTime.toISOString(),
      });
    }

    const ipKey = liveRedisKey.ipFail(ip ?? 'unknown');
    if (Number(await this.redis.get(ipKey)) >= MAX_FAILS_PER_IP) {
      throw blocked();
    }
    // Đếm trước khi so mật khẩu: gửi song song cả nghìn request cũng chỉ thử được 5 lần.
    const failKey = liveRedisKey.fail(share.id);
    const attempt = await this.redis.incr(failKey);
    if (attempt === 1 || attempt === MAX_FAILS_PER_LINK) {
      await this.redis.expire(failKey, LOCK_SECONDS);
    }
    if (attempt > MAX_FAILS_PER_LINK) throw blocked();

    if (!(await bcrypt.compare(password.trim(), share.passwordHash))) {
      if ((await this.redis.incr(ipKey)) === 1) {
        await this.redis.expire(ipKey, LOCK_SECONDS);
      }
      const locked = attempt === MAX_FAILS_PER_LINK;
      await this.log(
        locked ? 'live_share_blocked' : 'live_share_unlock_failed',
        share.id,
        { meetingId: meeting.id, ip },
        AuditLogSeverity.WARNING,
      );
      throw locked
        ? blocked()
        : liveError('LIVE_UNLOCK_WRONG', 'Mật khẩu không đúng');
    }

    await this.redis.del(failKey);
    const sessionId = randomUUID();
    const viewerToken = await this.jwt.signAsync(
      { typ: TOKEN_TYPE, sub: share.id, sid: sessionId },
      { secret: this.requireSecret(), expiresIn: SESSION_TTL_SECONDS },
    );
    await this.redis.setWithTtl(
      liveRedisKey.session(share.id),
      sessionId,
      SESSION_TTL_SECONDS,
    );
    this.access.invalidate(meeting.id);
    return { viewerToken, meetingId: meeting.id };
  }

  async verifyViewerToken(
    token: string,
  ): Promise<{ shareId: string; sessionId: string }> {
    const invalid = () =>
      liveError(
        'LIVE_SESSION_INVALID',
        'Phiên xem không hợp lệ hoặc đã hết hạn',
      );
    const secret = this.secret();
    if (!secret) throw invalid();
    let payload: { typ?: string; sub?: string; sid?: string };
    try {
      payload = await this.jwt.verifyAsync(token, { secret });
    } catch {
      throw invalid();
    }
    if (payload.typ !== TOKEN_TYPE || !payload.sub || !payload.sid) {
      throw invalid();
    }
    return { shareId: payload.sub, sessionId: payload.sid };
  }

  private async openLink(
    token: string,
  ): Promise<{ share: LiveShare; meeting: LiveMeeting }> {
    if (!LINK_TOKEN_REGEX.test(token)) throw invalidLink();
    const share = await this.repo.findShareByTokenHash(hashLinkToken(token));
    if (!share || share.revokedAt) throw invalidLink();
    const meeting = await this.repo.loadMeeting(share.meetingId);
    if (!meeting || meeting.deletedAt) throw invalidLink();
    return { share, meeting };
  }

  private secret(): string {
    return this.config.get<string>('MEETING_LIVE_TOKEN_SECRET', '') ?? '';
  }

  private requireSecret(): string {
    const secret = this.secret();
    if (!secret) {
      throw liveError(
        'LIVE_PASSWORD_LINK_NOT_CONFIGURED',
        'Máy chủ chưa cấu hình link kèm mật khẩu',
      );
    }
    return secret;
  }

  /** Không bao giờ đưa chuỗi link hay mật khẩu vào đây. */
  private log(
    actionType: string,
    shareId: string,
    meta: { userId?: string; meetingId: string; ip?: string } & Record<
      string,
      unknown
    >,
    severity: AuditLogSeverity = AuditLogSeverity.INFO,
  ): Promise<void> {
    const { userId, ip, ...metadataJson } = meta;
    return this.audit.logSecurityEvent({
      userId,
      actionType,
      entityType: 'meeting_live_shares',
      entityId: shareId,
      ipAddress: ip,
      severity,
      metadataJson,
    });
  }
}
