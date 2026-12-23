import type { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { AuditLogsService } from '../../administration/services/audit-logs.service.js';
import type { RedisService } from '../../redis/redis.service.js';
import { liveError, liveRedisKey } from '../meeting-live.constants.js';
import type {
  MeetingLiveRepository,
  NewShare,
  ShareRow,
} from '../meeting-live.repository.js';
import type { LiveMeeting, LiveShare } from '../meeting-live.types.js';
import type { NotificationsService } from '../../notifications/notifications.service.js';
import { LINK_TOKEN_REGEX } from '../utils/live-secret.util.js';
import type { LiveAccessService } from './live-access.service.js';
import { LiveShareService } from './live-share.service.js';

const d = (hm: string) => new Date(`2026-12-23T${hm}:00+07:00`);
const SECRET = 'bi-mat-ky-token-xem-live';
const code = (c: string) => ({ response: { error: { code: c } } });

/** Kho link + Redis chạy trong bộ nhớ, đủ để đi trọn luồng tạo → mở khóa → thu hồi. */
function setup(over: { secret?: string } = {}) {
  const meeting: LiveMeeting = {
    id: 'm1',
    title: 'Giao ban',
    roomId: 'r1',
    roomName: 'A107',
    status: 'scheduled',
    startTime: d('08:00'),
    endTime: d('09:00'),
    actualStartTime: null,
    actualEndTime: null,
    organizerId: 'chutri',
    hostId: null,
    deletedAt: null,
  };
  const shares: (LiveShare & { userIds: string[] })[] = [];
  const redis = new Map<string, string>();
  const repo = {
    activeUsers: jest.fn((ids: string[]) =>
      Promise.resolve(
        ids
          .filter((id) => ['u1', 'u2', 'doitac'].includes(id))
          .map((id) => ({
            id,
            fullName: `Tên ${id}`,
            isPartner: id === 'doitac',
          })),
      ),
    ),
    createShares: jest.fn((list: NewShare[]) => {
      const ids = list.map((s, i) => {
        const id = `s${shares.length + i + 1}`;
        return { id, ...s, revokedAt: null };
      });
      shares.push(...ids);
      return Promise.resolve(ids.map((s) => s.id));
    }),
    listShares: jest.fn((_m: string, kinds: string[]) =>
      Promise.resolve(
        shares
          .filter((s) => kinds.includes(s.kind))
          .map((s) => ({ id: s.id, kind: s.kind }) as ShareRow),
      ),
    ),
    findShareById: jest.fn((id: string) =>
      Promise.resolve(shares.find((s) => s.id === id) ?? null),
    ),
    findShareByTokenHash: jest.fn((h: string) =>
      Promise.resolve(shares.find((s) => s.tokenHash === h) ?? null),
    ),
    revokeShare: jest.fn((id: string) => {
      const s = shares.find((x) => x.id === id)!;
      s.revokedAt ??= new Date();
      return Promise.resolve();
    }),
    loadMeeting: jest.fn((id: string) =>
      Promise.resolve(id === 'm1' ? meeting : null),
    ),
  };
  const roles: Record<string, 'manager' | 'host'> = {
    bizadmin: 'manager',
    chutri: 'host',
  };
  const access = {
    resolveManage: jest.fn((userId: string) =>
      roles[userId]
        ? Promise.resolve({ meeting, role: roles[userId], shareId: null })
        : Promise.reject(liveError('LIVE_FORBIDDEN', 'x')),
    ),
    invalidate: jest.fn(),
  };
  const audit = { logSecurityEvent: jest.fn().mockResolvedValue(undefined) };
  const notifications = {
    createNotification: jest.fn().mockResolvedValue({}),
  };
  const svc = new LiveShareService(
    repo as unknown as MeetingLiveRepository,
    access as unknown as LiveAccessService,
    {
      get: (k: string) => Promise.resolve(redis.get(k) ?? null),
      exists: (k: string) => Promise.resolve(redis.has(k)),
      incr: (k: string) => {
        const n = Number(redis.get(k) ?? 0) + 1;
        redis.set(k, String(n));
        return Promise.resolve(n);
      },
      expire: () => Promise.resolve(),
      setWithTtl: (k: string, v: string) => {
        redis.set(k, v);
        return Promise.resolve();
      },
      del: (k: string) => {
        redis.delete(k);
        return Promise.resolve();
      },
    } as unknown as RedisService,
    new JwtService({}),
    {
      get: () => over.secret ?? SECRET,
    } as unknown as ConfigService,
    audit as unknown as AuditLogsService,
    notifications as unknown as NotificationsService,
  );
  return { notifications, svc, repo, access, audit, meeting, shares, redis };
}

const invite = async (s: ReturnType<typeof setup>, ...names: string[]) =>
  (await s.svc.create('bizadmin', 'm1', {
    kind: 'password',
    recipientNames: names,
  })) as { id: string; token: string; password: string }[];

describe('LiveShareService', () => {
  beforeEach(() => {
    jest.useFakeTimers({
      now: d('08:30'),
      doNotFake: ['nextTick', 'setImmediate'],
    });
  });
  afterEach(() => jest.useRealTimers());

  describe('tạo link', () => {
    it('tài khoản: nhiều người chung một link, không có mật khẩu', async () => {
      const s = setup();
      const out = await s.svc.create('chutri', 'm1', {
        kind: 'account',
        userIds: ['u1', 'u2'],
      });
      expect(out).toEqual([
        {
          id: 's1',
          kind: 'account',
          recipients: ['Tên u1', 'Tên u2'],
          token: expect.stringMatching(LINK_TOKEN_REGEX),
          password: null,
        },
      ]);
      expect(s.shares[0].userIds).toEqual(['u1', 'u2']);
      expect(s.access.invalidate).toHaveBeenCalledWith('m1');
    });

    it('báo cho từng tài khoản được chia sẻ, không kèm chuỗi link; báo lỗi vẫn tạo được link', async () => {
      const s = setup();
      s.notifications.createNotification.mockRejectedValue(new Error('x'));
      const [share] = await s.svc.create('chutri', 'm1', {
        kind: 'account',
        userIds: ['u1', 'u2'],
      });
      expect(s.notifications.createNotification.mock.calls).toEqual([
        [
          {
            notificationType: 'meeting_live_shared',
            channel: 'in_app',
            subject: 'Bạn được mời xem trực tiếp cuộc họp',
            content: 'Giao ban, 08:00-09:00 23/12/2026, A107',
            relatedEntityType: 'meeting',
            relatedEntityId: 'm1',
            recipientScope: 'user_list',
            recipientUserIds: ['u1', 'u2'],
            createdBy: 'chutri',
          },
        ],
      ]);
      expect(
        JSON.stringify(s.notifications.createNotification.mock.calls),
      ).not.toContain(share.token);
    });

    it('link mật khẩu không có tài khoản nên không báo', async () => {
      const s = setup();
      await invite(s, 'An');
      expect(s.notifications.createNotification).not.toHaveBeenCalled();
    });

    it('mật khẩu: mời 2 người ra 2 link và 2 mật khẩu khác nhau', async () => {
      const [an, binh] = await invite(setup(), 'An', 'Bình');
      expect(an.token).not.toBe(binh.token);
      expect(an.password).not.toBe(binh.password);
    });

    it('chủ trì không tạo được link mật khẩu', async () => {
      await expect(
        setup().svc.create('chutri', 'm1', {
          kind: 'password',
          recipientNames: ['An'],
        }),
      ).rejects.toMatchObject(code('LIVE_FORBIDDEN'));
    });

    it('có tài khoản không dùng được thì không tạo gì', async () => {
      const s = setup();
      await expect(
        s.svc.create('chutri', 'm1', {
          kind: 'account',
          userIds: ['u1', 'da-xoa'],
        }),
      ).rejects.toMatchObject({ status: 400 });
      expect(s.shares).toHaveLength(0);
    });

    it('tài khoản đối tác không vào được hệ thống nội bộ: báo tên ngay khi tạo', async () => {
      const s = setup();
      await expect(
        s.svc.create('chutri', 'm1', {
          kind: 'account',
          userIds: ['u1', 'doitac'],
        }),
      ).rejects.toMatchObject({
        status: 400,
        message: expect.stringContaining('Tên doitac'),
        response: {
          error: {
            code: 'LIVE_PARTNER_NOT_ALLOWED',
            details: { names: ['Tên doitac'] },
          },
        },
      });
      expect(s.shares).toHaveLength(0);
    });

    it('theo trạng thái cuộc họp: trước giờ được, đã hết hoặc không có phòng thì không', async () => {
      const s = setup();
      const dto = { kind: 'account' as const, userIds: ['u1'] };
      jest.setSystemTime(d('07:00'));
      await expect(s.svc.create('chutri', 'm1', dto)).resolves.toHaveLength(1);
      jest.setSystemTime(d('09:00'));
      await expect(s.svc.create('chutri', 'm1', dto)).rejects.toMatchObject(
        code('LIVE_ENDED'),
      );
      jest.setSystemTime(d('08:30'));
      s.meeting.roomId = null;
      await expect(s.svc.create('chutri', 'm1', dto)).rejects.toMatchObject(
        code('LIVE_NO_ROOM'),
      );
    });

    it('máy chủ thiếu khóa ký: chỉ link mật khẩu bị tắt', async () => {
      const s = setup({ secret: '' });
      await expect(invite(s, 'An')).rejects.toMatchObject(
        code('LIVE_PASSWORD_LINK_NOT_CONFIGURED'),
      );
      await expect(
        s.svc.create('chutri', 'm1', { kind: 'account', userIds: ['u1'] }),
      ).resolves.toHaveLength(1);
    });

    it('không ghi chuỗi link hay mật khẩu gốc xuống DB hoặc audit', async () => {
      const s = setup();
      const [an] = await invite(s, 'An');
      const written = JSON.stringify([
        s.repo.createShares.mock.calls,
        s.audit.logSecurityEvent.mock.calls,
      ]);
      expect(written).not.toContain(an.token);
      expect(written).not.toContain(an.password);
      expect(s.audit.logSecurityEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          actionType: 'live_share_created',
          userId: 'bizadmin',
        }),
      );
    });
  });

  describe('danh sách và thu hồi', () => {
    it('chủ trì chỉ thấy link tài khoản, quản trị thấy cả hai', async () => {
      const s = setup();
      await invite(s, 'An');
      await s.svc.create('chutri', 'm1', { kind: 'account', userIds: ['u1'] });
      expect((await s.svc.list('chutri', 'm1')).map((x) => x.kind)).toEqual([
        'account',
      ]);
      expect(await s.svc.list('bizadmin', 'm1')).toHaveLength(2);
    });

    it('chủ trì không thu hồi được link mật khẩu; link của cuộc họp khác coi như không có', async () => {
      const s = setup();
      const [an] = await invite(s, 'An');
      await expect(s.svc.revoke('chutri', 'm1', an.id)).rejects.toMatchObject(
        code('LIVE_LINK_INVALID'),
      );
      s.shares[0].meetingId = 'm2';
      await expect(s.svc.revoke('bizadmin', 'm1', an.id)).rejects.toMatchObject(
        code('LIVE_LINK_INVALID'),
      );
      expect(s.shares[0].revokedAt).toBeNull();
    });

    it('thu hồi hai lần không lỗi, chỉ ghi nhật ký lần đầu', async () => {
      const s = setup();
      const [an] = await invite(s, 'An');
      s.audit.logSecurityEvent.mockClear();
      await s.svc.revoke('bizadmin', 'm1', an.id);
      await s.svc.revoke('bizadmin', 'm1', an.id);
      expect(s.audit.logSecurityEvent).toHaveBeenCalledTimes(1);
      expect(s.access.invalidate).toHaveBeenCalledWith('m1');
    });
  });

  describe('mở link', () => {
    it('trả tên cuộc họp và trạng thái', async () => {
      const s = setup();
      const [an] = await invite(s, 'An');
      jest.setSystemTime(d('07:30'));
      expect(await s.svc.getLinkInfo(an.token)).toEqual({
        kind: 'password',
        state: 'upcoming',
        meetingId: 'm1',
        cancelled: false,
        meetingTitle: 'Giao ban',
        startTime: d('08:00').toISOString(),
        recipientName: 'An',
      });
    });

    it('sai dạng, không tồn tại, đã thu hồi, cuộc họp đã xóa: cùng một lỗi', async () => {
      const s = setup();
      const [an, binh] = await invite(s, 'An', 'Bình');
      await s.svc.revoke('bizadmin', 'm1', an.id);
      const errors: unknown[] = [];
      for (const t of ['abc', 'x'.repeat(43), an.token]) {
        errors.push(await s.svc.getLinkInfo(t).catch((e) => e.getResponse()));
      }
      s.meeting.deletedAt = new Date();
      errors.push(
        await s.svc.getLinkInfo(binh.token).catch((e) => e.getResponse()),
      );
      expect(errors[0]).toMatchObject({ error: { code: 'LIVE_LINK_INVALID' } });
      for (const e of errors) expect(e).toEqual(errors[0]);
    });
  });

  describe('mở khóa bằng mật khẩu', () => {
    it('đúng mật khẩu thì nhận token xem đúng link đó', async () => {
      const s = setup();
      const [an] = await invite(s, 'An');
      const out = await s.svc.unlock(an.token, an.password, '1.1.1.1');
      expect(out.meetingId).toBe('m1');
      const v = await s.svc.verifyViewerToken(out.viewerToken);
      expect(v.shareId).toBe(an.id);
      expect(s.redis.get(`meeting-live:share:${an.id}:sid`)).toBe(v.sessionId);
    });

    it('đưa cả link lẫn mật khẩu cho người khác: ai nhập sau thì xem, người trước bị đẩy ra và giành lại được', async () => {
      const s = setup();
      const [an] = await invite(s, 'An');
      const sid = () => s.redis.get(`meeting-live:share:${an.id}:sid`);
      const open = async (ip: string) => {
        const { viewerToken } = await s.svc.unlock(an.token, an.password, ip);
        return (await s.svc.verifyViewerToken(viewerToken)).sessionId;
      };
      const first = await open('1.1.1.1');
      expect(sid()).toBe(first);
      const second = await open('2.2.2.2');
      expect(second).not.toBe(first);
      expect(sid()).toBe(second);
      const back = await open('1.1.1.1');
      expect(sid()).toBe(back);
    });

    it('họp đã hủy: tạo link và nhập mật khẩu đều báo đã hủy', async () => {
      const s = setup();
      const [an] = await invite(s, 'An');
      s.meeting.status = 'cancelled';
      const cancelled = {
        response: {
          message: 'Cuộc họp đã bị hủy',
          error: { code: 'LIVE_ENDED', details: { cancelled: true } },
        },
      };
      await expect(
        s.svc.unlock(an.token, an.password, '1.1.1.1'),
      ).rejects.toMatchObject(cancelled);
      await expect(invite(s, 'Bình')).rejects.toMatchObject(cancelled);
    });

    it('bỏ qua khoảng trắng thừa khi dán mật khẩu', async () => {
      const s = setup();
      const [an] = await invite(s, 'An');
      await expect(
        s.svc.unlock(an.token, ` ${an.password}\n`, '1.1.1.1'),
      ).resolves.toBeDefined();
    });

    it('sai 5 lần thì khóa, nhập đúng cũng không mở được', async () => {
      const s = setup();
      const [an, binh] = await invite(s, 'An', 'Bình');
      for (let i = 0; i < 4; i++) {
        await expect(
          s.svc.unlock(an.token, 'sai', '1.1.1.1'),
        ).rejects.toMatchObject(code('LIVE_UNLOCK_WRONG'));
      }
      await expect(
        s.svc.unlock(an.token, 'sai', '1.1.1.1'),
      ).rejects.toMatchObject(code('LIVE_UNLOCK_BLOCKED'));
      await expect(
        s.svc.unlock(an.token, an.password, '2.2.2.2'),
      ).rejects.toMatchObject(code('LIVE_UNLOCK_BLOCKED'));
      await expect(
        s.svc.unlock(binh.token, binh.password, '1.1.1.1'),
      ).resolves.toBeDefined();
      expect(
        s.audit.logSecurityEvent.mock.calls.map(([a]) => a.actionType),
      ).toEqual(
        expect.arrayContaining([
          'live_share_unlock_failed',
          'live_share_blocked',
        ]),
      );
    });

    it('nhập đúng thì xóa số lần sai trước đó', async () => {
      const s = setup();
      const [an] = await invite(s, 'An');
      for (let round = 0; round < 2; round++) {
        for (let i = 0; i < 4; i++) {
          await s.svc.unlock(an.token, 'sai', '1.1.1.1').catch(() => null);
        }
        await expect(
          s.svc.unlock(an.token, an.password, '1.1.1.1'),
        ).resolves.toBeDefined();
      }
    });

    it('một IP dò nhiều link: sau 30 lần sai thì bị chặn', async () => {
      const s = setup();
      const links = await invite(s, 'An', 'Bình', 'Chi');
      const wrong = (i: number) =>
        s.svc.unlock(links[i].token, 'sai', '9.9.9.9').catch(() => null);
      await wrong(0);
      expect(s.redis.get(liveRedisKey.ipFail('9.9.9.9'))).toBe('1');
      // Đặt sẵn bộ đếm thay vì so mật khẩu 30 lần (bcrypt chậm, test dễ quá giờ khi máy bận).
      s.redis.set(liveRedisKey.ipFail('9.9.9.9'), '29');
      await expect(
        s.svc.unlock(links[1].token, 'sai', '9.9.9.9'),
      ).rejects.toMatchObject(code('LIVE_UNLOCK_WRONG'));
      await expect(
        s.svc.unlock(links[2].token, links[2].password, '9.9.9.9'),
      ).rejects.toMatchObject(code('LIVE_UNLOCK_BLOCKED'));
      await expect(
        s.svc.unlock(links[2].token, links[2].password, '8.8.8.8'),
      ).resolves.toBeDefined();
    });

    it('link tài khoản không mở khóa được; ngoài giờ họp báo đúng trạng thái', async () => {
      const s = setup();
      const [acc] = await s.svc.create('chutri', 'm1', {
        kind: 'account',
        userIds: ['u1'],
      });
      await expect(
        s.svc.unlock(acc.token, 'x', '1.1.1.1'),
      ).rejects.toMatchObject(code('LIVE_LINK_INVALID'));
      const [an] = await invite(s, 'An');
      jest.setSystemTime(d('07:30'));
      await expect(
        s.svc.unlock(an.token, an.password, '1.1.1.1'),
      ).rejects.toMatchObject(code('LIVE_NOT_STARTED'));
      jest.setSystemTime(d('09:00'));
      await expect(
        s.svc.unlock(an.token, an.password, '1.1.1.1'),
      ).rejects.toMatchObject(code('LIVE_ENDED'));
    });

    it('mở lại link An ở máy khác chỉ thay phiên của An', async () => {
      const s = setup();
      const [an, binh] = await invite(s, 'An', 'Bình');
      const sid = (id: string) => s.redis.get(`meeting-live:share:${id}:sid`);
      await s.svc.unlock(an.token, an.password, '1.1.1.1');
      await s.svc.unlock(binh.token, binh.password, '1.1.1.1');
      const before = { an: sid(an.id), binh: sid(binh.id) };
      await s.svc.unlock(an.token, an.password, '2.2.2.2');
      expect(sid(an.id)).not.toBe(before.an);
      expect(sid(binh.id)).toBe(before.binh);
      expect(s.access.invalidate).toHaveBeenCalledWith('m1');
    });

    it('từ chối token ký bằng khóa khác hoặc sai loại', async () => {
      const s = setup();
      const jwt = new JwtService({});
      const payload = { typ: 'meeting_live', sub: 's1', sid: 'x' };
      for (const t of [
        jwt.sign(payload, { secret: 'khoa-khac-hoan-toan-123' }),
        jwt.sign({ ...payload, typ: 'guest' }, { secret: SECRET }),
        'rac',
      ]) {
        await expect(s.svc.verifyViewerToken(t)).rejects.toMatchObject(
          code('LIVE_SESSION_INVALID'),
        );
      }
    });
  });
});
