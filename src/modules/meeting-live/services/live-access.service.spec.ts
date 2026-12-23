import type { AuthzReadRepository } from '../../auth/repositories/authz-read.repository.js';
import type { RedisService } from '../../redis/redis.service.js';
import type { MeetingLiveRepository } from '../meeting-live.repository.js';
import type {
  LiveMeeting,
  LiveShare,
  LiveViewer,
} from '../meeting-live.types.js';
import { LiveAccessService } from './live-access.service.js';

const d = (hm: string) => new Date(`2026-12-23T${hm}:00+07:00`);
const MEETING: LiveMeeting = {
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
  hostId: 'host',
  deletedAt: null,
};
const PERMS: Record<string, string[]> = {
  sysadmin: ['meeting.live.manage'],
  baove: ['hgvision.camera.read'],
};

function setup() {
  const meetings = new Map<string, LiveMeeting>([
    ['m1', { ...MEETING }],
    ['m2', { ...MEETING, id: 'm2', organizerId: 'khac', hostId: null }],
  ]);
  /** link tài khoản: người nhận -> cuộc họp */
  const recipients = new Map([
    ['khach', { meetingId: 'm1', shareId: 's-acc' }],
  ]);
  const shares = new Map<string, LiveShare>([
    [
      's-pw',
      {
        id: 's-pw',
        meetingId: 'm1',
        kind: 'password',
        tokenHash: 'x',
        passwordHash: 'x',
        recipientName: 'An',
        revokedAt: null,
      },
    ],
  ]);
  const redis = new Map([['meeting-live:share:s-pw:sid', 'sid1']]);
  const locked = new Set<string>();
  const repo = {
    loadMeeting: jest.fn((id: string) =>
      Promise.resolve(meetings.get(id) ?? null),
    ),
    activeUsers: jest.fn((ids: string[]) =>
      Promise.resolve(
        ids
          .filter((id) => !locked.has(id))
          .map((id) => ({ id, fullName: id, isPartner: false })),
      ),
    ),
    findRecipientShareId: jest.fn((userId: string, meetingId: string) => {
      const hit = recipients.get(userId);
      return Promise.resolve(hit?.meetingId === meetingId ? hit.shareId : null);
    }),
    findShareById: jest.fn((id: string) =>
      Promise.resolve(shares.get(id) ?? null),
    ),
  };
  const svc = new LiveAccessService(
    repo as unknown as MeetingLiveRepository,
    {
      getEffectiveRolesAndPermissions: (id: string) =>
        Promise.resolve({
          roles: id.startsWith('nghiepvu') ? ['BUSINESS_ADMIN'] : [],
          permissions: PERMS[id] ?? [],
        }),
    } as unknown as AuthzReadRepository,
    {
      get: (k: string) => Promise.resolve(redis.get(k) ?? null),
    } as unknown as RedisService,
  );
  return { svc, repo, meetings, recipients, shares, redis, locked };
}

const user = (userId: string): LiveViewer => ({ kind: 'user', userId });
const link = (sessionId = 'sid1'): LiveViewer => ({
  kind: 'link',
  shareId: 's-pw',
  sessionId,
});
const code = (c: string) => ({ response: { error: { code: c } } });

describe('LiveAccessService', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(d('08:30'));
  });
  afterEach(() => jest.useRealTimers());

  it.each([
    ['sysadmin', 'manager', null],
    ['chutri', 'host', null],
    ['host', 'host', null],
    ['khach', 'recipient', 's-acc'],
  ])('%s xem được với vai trò %s', async (id, role, shareId) => {
    expect(await setup().svc.assertLive(user(id), 'm1')).toMatchObject({
      role,
      shareId,
      state: 'live',
    });
  });

  it.each(['nguoiduhop', 'sinhvien', 'baove'])(
    '%s không nằm trong danh sách thì bị chặn',
    async (id) => {
      await expect(setup().svc.resolve(user(id), 'm1')).rejects.toMatchObject(
        code('LIVE_FORBIDDEN'),
      );
    },
  );

  it('quản trị nghiệp vụ chỉ đặt giúp người khác thì không phải chủ trì', async () => {
    const { svc, meetings } = setup();
    meetings.set('m1', { ...MEETING, organizerId: 'nghiepvu' });
    await expect(svc.resolve(user('nghiepvu'), 'm1')).rejects.toMatchObject(
      code('LIVE_FORBIDDEN'),
    );
  });

  it.each([
    ['được ghi là chủ trì', { organizerId: 'khac', hostId: 'nghiepvu' }],
    ['tạo và không có chủ trì khác', { organizerId: 'nghiepvu', hostId: null }],
  ])('quản trị nghiệp vụ %s thì vẫn là chủ trì', async (_, over) => {
    const { svc, meetings } = setup();
    meetings.set('m1', { ...MEETING, ...over });
    expect((await svc.resolve(user('nghiepvu'), 'm1')).role).toBe('host');
  });

  it('chủ trì và người nhận link không xem được cuộc họp khác', async () => {
    const { svc } = setup();
    for (const id of ['chutri', 'khach']) {
      await expect(svc.resolve(user(id), 'm2')).rejects.toMatchObject(
        code('LIVE_FORBIDDEN'),
      );
    }
  });

  it('cuộc họp không tồn tại trả cùng lỗi với không có quyền', async () => {
    await expect(
      setup().svc.resolve(user('chutri'), 'khong-co'),
    ).rejects.toMatchObject(code('LIVE_FORBIDDEN'));
  });

  describe('người xem bằng mật khẩu', () => {
    it('xem được đúng cuộc họp của link', async () => {
      expect(await setup().svc.assertLive(link(), 'm1')).toMatchObject({
        role: 'link',
        shareId: 's-pw',
      });
    });
    it('không xem được cuộc họp khác', async () => {
      await expect(setup().svc.resolve(link(), 'm2')).rejects.toMatchObject(
        code('LIVE_FORBIDDEN'),
      );
    });
    it('link bị thu hồi', async () => {
      const s = setup();
      s.shares.get('s-pw')!.revokedAt = d('08:29');
      await expect(s.svc.resolve(link(), 'm1')).rejects.toMatchObject(
        code('LIVE_LINK_REVOKED'),
      );
    });
    it('phiên mất trên Redis: báo hết phiên chứ không báo có người mở nơi khác', async () => {
      const { svc, redis } = setup();
      redis.clear();
      await expect(svc.resolve(link(), 'm1')).rejects.toMatchObject(
        code('LIVE_SESSION_INVALID'),
      );
    });
    it('đã mở khóa ở máy khác', async () => {
      await expect(
        setup().svc.resolve(link('sid-cu'), 'm1'),
      ).rejects.toMatchObject(code('LIVE_SESSION_REPLACED'));
    });
  });

  it.each(['sysadmin', 'chutri', 'khach'])(
    'tài khoản %s bị khóa khi đang xem thì hết xem sau 5 giây',
    async (id) => {
      const { svc, locked } = setup();
      await svc.assertLive(user(id), 'm1');
      locked.add(id);
      jest.advanceTimersByTime(5_000);
      await expect(svc.assertLive(user(id), 'm1')).rejects.toMatchObject(
        code('LIVE_FORBIDDEN'),
      );
    },
  );

  it('resolveManage: người nhận link không quản lý được link', async () => {
    const { svc } = setup();
    await expect(svc.resolveManage('khach', 'm1')).rejects.toMatchObject(
      code('LIVE_FORBIDDEN'),
    );
    expect(await svc.resolveManage('chutri', 'm1')).toMatchObject({
      role: 'host',
    });
  });

  it('chưa tới giờ và đã hết giờ báo mã riêng', async () => {
    const { svc } = setup();
    jest.setSystemTime(d('07:30'));
    await expect(svc.assertLive(user('host'), 'm1')).rejects.toMatchObject(
      code('LIVE_NOT_STARTED'),
    );
    jest.setSystemTime(d('09:00'));
    await expect(svc.assertLive(user('host'), 'm1')).rejects.toMatchObject(
      code('LIVE_ENDED'),
    );
  });

  it('hết giờ trong lúc kết quả còn trong cache vẫn bị chặn ngay', async () => {
    const { svc } = setup();
    jest.setSystemTime(new Date(d('09:00').getTime() - 1000));
    await svc.assertLive(user('host'), 'm1');
    jest.setSystemTime(d('09:00'));
    await expect(svc.assertLive(user('host'), 'm1')).rejects.toMatchObject(
      code('LIVE_ENDED'),
    );
  });

  it('VPĐT đổi giờ kết thúc khi đang xem: có hiệu lực sau 5 giây, cả hai chiều', async () => {
    const { svc, meetings } = setup();
    await svc.assertLive(user('host'), 'm1');
    meetings.set('m1', { ...MEETING, endTime: d('08:20') });
    jest.advanceTimersByTime(5_000);
    await expect(svc.assertLive(user('host'), 'm1')).rejects.toMatchObject(
      code('LIVE_ENDED'),
    );
    meetings.set('m1', { ...MEETING, endTime: d('09:30') });
    jest.advanceTimersByTime(5_000);
    await expect(svc.assertLive(user('host'), 'm1')).resolves.toBeDefined();
  });

  it('nhiều request trong 5 giây chỉ đọc DB một lần; invalidate thì đọc lại ngay', async () => {
    const { svc, repo } = setup();
    await Promise.all([
      svc.assertLive(user('host'), 'm1'),
      svc.assertLive(user('host'), 'm1'),
    ]);
    await svc.assertLive(user('host'), 'm1');
    expect(repo.loadMeeting).toHaveBeenCalledTimes(1);
    svc.invalidate('m1');
    await svc.assertLive(user('host'), 'm1');
    expect(repo.loadMeeting).toHaveBeenCalledTimes(2);
  });

  it('không giữ lại kết quả bị từ chối', async () => {
    const { svc, recipients } = setup();
    await expect(svc.resolve(user('moi'), 'm1')).rejects.toBeDefined();
    recipients.set('moi', { meetingId: 'm1', shareId: 's2' });
    expect(await svc.resolve(user('moi'), 'm1')).toMatchObject({
      role: 'recipient',
    });
  });
});
