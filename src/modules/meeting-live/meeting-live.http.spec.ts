import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AuthzReadRepository } from '../auth/repositories/authz-read.repository.js';
import { AuthConfigService } from '../auth/services/auth-config.service.js';
import { RequestIdentityResolver } from '../auth/services/request-identity.resolver.js';
import { RedisService } from '../redis/redis.service.js';
import { LiveLinkController } from './controllers/live-link.controller.js';
import { MeetingLiveController } from './controllers/meeting-live.controller.js';
import { liveError, LiveErrorCode } from './meeting-live.constants.js';
import { MeetingLiveRepository } from './meeting-live.repository.js';
import { LiveAccessService } from './services/live-access.service.js';
import { LiveCameraService } from './services/live-camera.service.js';
import { LiveShareService } from './services/live-share.service.js';
import { LiveSummaryService } from './services/live-summary.service.js';
import { LiveViewLogService } from './services/live-view-log.service.js';

const M = '11111111-1111-4111-8111-111111111111';
const D = '22222222-2222-4222-8222-222222222222';
const S = '33333333-3333-4333-8333-333333333333';
const NHAN_VIEN = 'khoa-access-token-noi-bo';
const TOKEN_XEM = 'token-xem';

describe('API live cuộc họp', () => {
  let app: INestApplication;
  const jwt = new JwtService({});
  const bearer = (userId: string) =>
    `Bearer ${jwt.sign({ sub: userId }, { secret: NHAN_VIEN })}`;
  const meeting = {
    id: M,
    roomId: 'r1',
    status: 'scheduled',
    startTime: new Date(Date.now() - 600_000),
    endTime: new Date(Date.now() + 600_000),
  };
  const access = {
    assertLive: jest.fn(),
    resolve: jest.fn(),
    resolveManage: jest.fn(),
  };
  const shares = {
    verifyViewerToken: jest.fn((t: string) =>
      t === TOKEN_XEM
        ? Promise.resolve({ shareId: S, sessionId: 'sid' })
        : Promise.reject(liveError('LIVE_SESSION_INVALID', 'x')),
    ),
    create: jest.fn(),
    list: jest.fn(),
    revoke: jest.fn(),
    getLinkInfo: jest.fn(),
    unlock: jest.fn(),
  };
  const cameras = {
    list: jest.fn(),
    playlist: jest.fn(),
    segment: jest.fn(),
    hasCamera: jest.fn(),
  };
  const summary = { get: jest.fn(), countArrived: jest.fn() };
  const viewLog = { touch: jest.fn() };
  const repo = { activeMeetings: jest.fn() };

  beforeAll(async () => {
    const mod = await Test.createTestingModule({
      controllers: [MeetingLiveController, LiveLinkController],
      providers: [
        RequestIdentityResolver,
        { provide: JwtService, useValue: jwt },
        {
          provide: AuthConfigService,
          useValue: { getAccessTokenSecret: () => NHAN_VIEN },
        },
        {
          provide: RedisService,
          useValue: {
            exists: () => Promise.resolve(false),
            get: () => Promise.resolve(null),
          },
        },
        {
          provide: AuthzReadRepository,
          useValue: {
            getEffectiveRolesAndPermissions: (id: string) =>
              Promise.resolve({
                roles: [],
                permissions: id === 'bizadmin' ? ['meeting.live.manage'] : [],
              }),
          },
        },
        { provide: LiveAccessService, useValue: access },
        { provide: LiveShareService, useValue: shares },
        { provide: LiveCameraService, useValue: cameras },
        { provide: LiveSummaryService, useValue: summary },
        { provide: LiveViewLogService, useValue: viewLog },
        { provide: MeetingLiveRepository, useValue: repo },
      ],
    }).compile();
    app = mod.createNestApplication();
    await app.init();
  });
  afterAll(() => app.close());

  beforeEach(() => {
    jest.clearAllMocks();
    access.assertLive.mockResolvedValue({
      meeting,
      role: 'link',
      shareId: S,
      state: 'live',
    });
    access.resolve.mockResolvedValue({
      meeting,
      role: 'host',
      shareId: null,
      state: 'live',
    });
    const file = {
      status: 200,
      contentType: 'video/mp4',
      body: Buffer.from('v'),
    };
    cameras.playlist.mockResolvedValue(file);
    cameras.segment.mockResolvedValue(file);
    cameras.list.mockResolvedValue([]);
    cameras.hasCamera.mockResolvedValue(true);
    summary.get.mockResolvedValue({ total: 3 });
    viewLog.touch.mockResolvedValue(undefined);
  });

  const get = (path: string, auth?: string) => {
    const r = request(app.getHttpServer()).get(path);
    return auth ? r.set('Authorization', auth) : r;
  };
  const viewerRoutes = [
    `/meeting-live/${M}/summary`,
    `/meeting-live/${M}/cameras`,
    `/meeting-live/${M}/cameras/${D}/index.m3u8`,
    `/meeting-live/${M}/cameras/${D}/segment?path=/abc/1.mp4`,
  ];

  describe.each(viewerRoutes)('GET %s', (path) => {
    it('token xem hợp lệ thì vào được', async () => {
      await get(path, `Bearer ${TOKEN_XEM}`).expect(200);
      expect(access.assertLive).toHaveBeenCalledWith(
        { kind: 'link', shareId: S, sessionId: 'sid' },
        M,
      );
    });

    it('không đăng nhập → 401', () => get(path).expect(401));

    it.each([
      ['LIVE_ENDED', 410],
      ['LIVE_FORBIDDEN', 403],
      ['LIVE_LINK_REVOKED', 410],
      ['LIVE_SESSION_REPLACED', 401],
    ] as [LiveErrorCode, number][])(
      '%s → %s, không trả nội dung',
      async (code, status) => {
        access.assertLive.mockRejectedValue(liveError(code, 'x'));
        const res = await get(path, bearer('u1')).expect(status);
        expect(res.body.error.code).toBe(code);
        for (const fn of [
          summary.get,
          cameras.list,
          cameras.playlist,
          cameras.segment,
        ]) {
          expect(fn).not.toHaveBeenCalled();
        }
      },
    );
  });

  it('video không được trình duyệt hay proxy giữ lại', async () => {
    for (const path of viewerRoutes.slice(2)) {
      const res = await get(path, `Bearer ${TOKEN_XEM}`);
      expect(res.headers['cache-control']).toBe('private, no-store');
      expect(res.headers['content-type']).toContain('video/mp4');
    }
  });

  it('mở trang live thì ghi nhật ký xem', async () => {
    await get(viewerRoutes[0], `Bearer ${TOKEN_XEM}`);
    expect(viewLog.touch).toHaveBeenCalledTimes(1);
  });

  it('id sai dạng → 400', () =>
    get('/meeting-live/abc/summary', bearer('u1')).expect(400));

  it('token xem không vào được API quản lý', async () => {
    const auth = `Bearer ${TOKEN_XEM}`;
    await get(`/meeting-live/${M}/shares`, auth).expect(401);
    await get('/meeting-live/active', auth).expect(401);
    await request(app.getHttpServer())
      .post(`/meeting-live/${M}/shares`)
      .set('Authorization', auth)
      .send({ kind: 'account', userIds: [D] })
      .expect(401);
  });

  it('danh sách đang diễn ra: chỉ quản trị nghiệp vụ, bỏ cuộc họp đã đóng', async () => {
    await get('/meeting-live/active', bearer('u1')).expect(403);
    repo.activeMeetings.mockResolvedValue([
      {
        ...meeting,
        title: 'Giao ban',
        roomName: 'A107',
        hostName: 'An',
        hasCamera: true,
      },
      { ...meeting, id: D, status: 'cancelled' },
    ]);
    summary.countArrived.mockResolvedValue(
      new Map([[M, { arrived: 12, total: 15 }]]),
    );
    const res = await get('/meeting-live/active', bearer('bizadmin')).expect(
      200,
    );
    expect(res.body.data).toEqual([
      {
        meetingId: M,
        title: 'Giao ban',
        roomName: 'A107',
        startTime: meeting.startTime.toISOString(),
        endTime: meeting.endTime.toISOString(),
        hostName: 'An',
        arrived: 12,
        total: 15,
        hasCamera: true,
      },
    ]);
  });

  describe('GET access (để FE biết hiện nút nào)', () => {
    const flags = async (role: string | null) => {
      if (role) {
        access.resolve.mockResolvedValue({
          meeting,
          role,
          shareId: null,
          state: 'live',
        });
      } else {
        access.resolve.mockRejectedValue(liveError('LIVE_FORBIDDEN', 'x'));
      }
      return (await get(`/meeting-live/${M}/access`, bearer('u1')).expect(200))
        .body.data;
    };
    it.each([
      ['manager', true, true, true],
      ['host', true, true, false],
      ['recipient', true, false, false],
    ])('%s', async (role, canView, canShareAccount, canSharePassword) =>
      expect(await flags(role)).toEqual({
        state: 'live',
        cancelled: false,
        hasCamera: true,
        canView,
        canShareAccount,
        canSharePassword,
      }),
    );
    it('không có quyền: 200 với mọi cờ tắt, không lộ trạng thái cuộc họp', async () =>
      expect(await flags(null)).toEqual({
        state: null,
        cancelled: false,
        hasCamera: false,
        canView: false,
        canShareAccount: false,
        canSharePassword: false,
      }));
  });

  it('tạo link: trả link và mật khẩu, phản hồi không được lưu lại', async () => {
    shares.create.mockResolvedValue([{ id: S, token: 't', password: 'p' }]);
    const res = await request(app.getHttpServer())
      .post(`/meeting-live/${M}/shares`)
      .set('Authorization', bearer('bizadmin'))
      .send({ kind: 'password', recipientNames: [' An '], la: 'x' })
      .expect(201);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(shares.create).toHaveBeenCalledWith('bizadmin', M, {
      kind: 'password',
      recipientNames: ['An'],
    });
    await request(app.getHttpServer())
      .post(`/meeting-live/${M}/shares`)
      .set('Authorization', bearer('bizadmin'))
      .send({ kind: 'password', recipientNames: ['  '] })
      .expect(400);
    // Toàn ký tự ẩn thì coi như không có tên.
    await request(app.getHttpServer())
      .post(`/meeting-live/${M}/shares`)
      .set('Authorization', bearer('bizadmin'))
      .send({ kind: 'password', recipientNames: ['\u200b\u0000'] })
      .expect(400);
    expect(shares.create).toHaveBeenCalledTimes(1);
    // Ký tự lạ dính khi dán từ Word/Excel làm Postgres báo lỗi 500.
    await request(app.getHttpServer())
      .post(`/meeting-live/${M}/shares`)
      .set('Authorization', bearer('bizadmin'))
      .send({
        kind: 'password',
        recipientNames: ['An\u0000\tPhòng\u200b HC\ud800', 'Bình 😀'],
      })
      .expect(201);
    expect(shares.create).toHaveBeenLastCalledWith('bizadmin', M, {
      kind: 'password',
      recipientNames: ['An Phòng HC', 'Bình 😀'],
    });
  });

  it('mở khóa link: công khai, truyền IP để chống dò', async () => {
    shares.unlock.mockResolvedValue({ viewerToken: 'v', meetingId: M });
    const res = await request(app.getHttpServer())
      .post('/live-links/abc/unlock')
      .send({ password: 'K7mP-42xQ' })
      .expect(200);
    expect(res.body.data).toEqual({ viewerToken: 'v', meetingId: M });
    expect(res.headers['cache-control']).toBe('no-store');
    expect(shares.unlock).toHaveBeenCalledWith(
      'abc',
      'K7mP-42xQ',
      expect.stringContaining('127.0.0.1'),
    );
    await request(app.getHttpServer())
      .post('/live-links/abc/unlock')
      .send({ password: { $ne: 1 } })
      .expect(400);
    // Bấm nhầm ô trống không được tính là một lần nhập sai.
    await request(app.getHttpServer())
      .post('/live-links/abc/unlock')
      .send({ password: '   ' })
      .expect(400);
    expect(shares.unlock).toHaveBeenCalledTimes(1);
  });
});
