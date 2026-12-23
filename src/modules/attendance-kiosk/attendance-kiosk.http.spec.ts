import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { SNAPSHOT_ENTITY_TYPES } from '../administration/services/data-retention.service.js';
import { AuthzReadRepository } from '../auth/repositories/authz-read.repository.js';
import { AuthConfigService } from '../auth/services/auth-config.service.js';
import { RequestIdentityResolver } from '../auth/services/request-identity.resolver.js';
import {
  generateLinkToken,
  hashLinkToken,
} from '../meeting-live/utils/live-secret.util.js';
import { RedisService } from '../redis/redis.service.js';
import { StorageService } from '../storage/storage.service.js';
import { KIOSK_PHOTO_ENTITY } from './attendance-kiosk.constants.js';
import { AttendanceKioskRepository } from './attendance-kiosk.repository.js';
import { KioskAdminController } from './controllers/kiosk-admin.controller.js';
import { KioskDeviceController } from './controllers/kiosk-device.controller.js';
import { KioskAdminService } from './services/kiosk-admin.service.js';
import { KioskScanService } from './services/kiosk-scan.service.js';

const K = '11111111-1111-4111-8111-111111111111';
const R = '22222222-2222-4222-8222-222222222222';
const NHAN_VIEN = 'khoa-access-token-noi-bo';
const TOKEN = generateLinkToken();
const MAY = generateLinkToken();
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(50)]);

describe('API máy điểm danh', () => {
  let app: INestApplication;
  const jwt = new JwtService({});
  const bearer = (userId: string) =>
    `Bearer ${jwt.sign({ sub: userId }, { secret: NHAN_VIEN })}`;
  const kioskAuth = `Bearer ${TOKEN}.${MAY}`;
  const start = new Date(Date.now() - 600_000);
  const end = new Date(Date.now() + 600_000);
  const repo = {
    findByTokenHash: jest.fn(),
    touch: jest.fn(),
    roomMeetings: jest.fn(),
    scans: jest.fn(),
    scanPhotoKey: jest.fn(),
  };
  const admin = {
    create: jest.fn(),
    update: jest.fn(),
    remove: jest.fn(),
    renew: jest.fn(),
    revoke: jest.fn(),
    list: jest.fn(),
  };
  const scanner = { scan: jest.fn() };
  const storage = { downloadFile: jest.fn() };

  beforeAll(async () => {
    const mod = await Test.createTestingModule({
      controllers: [KioskAdminController, KioskDeviceController],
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
                permissions:
                  id === 'bizadmin' ? ['attendance.kiosk.manage'] : [],
              }),
          },
        },
        { provide: AttendanceKioskRepository, useValue: repo },
        { provide: KioskAdminService, useValue: admin },
        { provide: KioskScanService, useValue: scanner },
        { provide: StorageService, useValue: storage },
      ],
    }).compile();
    app = mod.createNestApplication();
    await app.init();
  });
  afterAll(() => app.close());

  beforeEach(() => {
    jest.clearAllMocks();
    repo.findByTokenHash.mockImplementation((h: string) =>
      Promise.resolve(
        h === hashLinkToken(TOKEN)
          ? {
              id: K,
              name: 'Máy 1',
              roomId: R,
              roomName: 'A101',
              deviceHash: hashLinkToken(MAY),
            }
          : null,
      ),
    );
    repo.touch.mockResolvedValue(undefined);
    repo.roomMeetings.mockResolvedValue([
      {
        id: 'm1',
        title: 'Giao ban',
        hostName: 'An',
        startTime: start,
        endTime: end,
        actualEndTime: null,
        status: 'scheduled',
        attendanceEnabled: true,
        arrived: 2,
        total: 9,
      },
      {
        id: 'm2',
        title: 'Chiều',
        hostName: null,
        startTime: new Date(end.getTime() + 7200_000),
        endTime: new Date(end.getTime() + 9000_000),
        actualEndTime: null,
        status: 'scheduled',
        attendanceEnabled: true,
        arrived: 0,
        total: 3,
      },
    ]);
    repo.scans.mockResolvedValue([]);
    admin.list.mockResolvedValue([]);
    admin.create.mockResolvedValue({ id: K, token: TOKEN });
    admin.renew.mockResolvedValue({ token: TOKEN });
    scanner.scan.mockResolvedValue({ outcome: 'unknown' });
    storage.downloadFile.mockResolvedValue(JPEG);
  });

  const call = (
    method: 'get' | 'post' | 'patch' | 'delete',
    path: string,
    auth?: string,
  ) => {
    const r = request(app.getHttpServer())[method](path);
    return auth ? r.set('Authorization', auth) : r;
  };
  const adminRoutes: ['get' | 'post' | 'patch' | 'delete', string][] = [
    ['get', '/attendance-kiosks'],
    ['post', '/attendance-kiosks'],
    ['patch', `/attendance-kiosks/${K}`],
    ['post', `/attendance-kiosks/${K}/renew`],
    ['delete', `/attendance-kiosks/${K}`],
    ['post', `/attendance-kiosks/${K}/remove`],
    ['get', `/attendance-kiosks/${K}/scans?date=2026-12-24`],
    ['get', `/attendance-kiosks/scans/${K}/photo`],
  ];

  describe('ai vào được đâu', () => {
    it.each(adminRoutes)('%s %s: chỉ quản trị nghiệp vụ', async (m, path) => {
      await call(m, path).expect(401);
      await call(m, path, bearer('nhanvien')).expect(403);
      await call(m, path, kioskAuth).expect(401);
      for (const fn of Object.values(admin)) expect(fn).not.toHaveBeenCalled();
    });

    it.each([
      ['get', '/attendance-kiosk/state'],
      ['post', '/attendance-kiosk/scan'],
    ] as ['get' | 'post', string][])(
      '%s %s: chỉ máy, tài khoản quản trị cũng không dùng được',
      async (m, path) => {
        for (const auth of [undefined, bearer('bizadmin')]) {
          const res = await call(m, path, auth).expect(401);
          expect(res.body.error.code).toBe('KIOSK_INVALID');
        }
        expect(scanner.scan).not.toHaveBeenCalled();
      },
    );
  });

  it('state: phòng, giờ máy chủ, lịch, cuộc đang nhận điểm danh; không lưu đệm', async () => {
    const res = await call('get', '/attendance-kiosk/state', kioskAuth).expect(
      200,
    );
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.data).toMatchObject({
      roomName: 'A101',
      openMeetingIds: ['m1'],
      meetings: [{ id: 'm1', arrived: 2, total: 9 }, { id: 'm2' }],
    });
    expect(Math.abs(Date.parse(res.body.data.now) - Date.now())).toBeLessThan(
      5000,
    );
    expect(JSON.stringify(res.body)).not.toMatch(/hash/i);
  });

  it('state: máy chưa có phòng → lịch rỗng, không hỏi DB', async () => {
    repo.findByTokenHash.mockResolvedValue({
      id: K,
      name: 'x',
      roomId: null,
      roomName: null,
      deviceHash: hashLinkToken(MAY),
    });
    const res = await call('get', '/attendance-kiosk/state', kioskAuth).expect(
      200,
    );
    expect(res.body.data).toMatchObject({ roomName: null, meetings: [] });
    expect(repo.roomMeetings).not.toHaveBeenCalled();
  });

  describe('scan', () => {
    const post = () => call('post', '/attendance-kiosk/scan', kioskAuth);
    it('ảnh JPEG → chuyển nguyên ảnh cho bước nhận diện', async () => {
      const res = await post().attach('image', JPEG, 'a.jpg').expect(200);
      expect(res.body.data).toEqual({ outcome: 'unknown' });
      expect(res.headers['cache-control']).toBe('no-store');
      expect(scanner.scan).toHaveBeenCalledWith(
        expect.objectContaining({ id: K, roomId: R }),
        JPEG,
      );
    });

    it('thiếu ảnh hoặc tệp không phải JPEG (dù đặt tên .jpg) → 400', async () => {
      await post().expect(400);
      await post()
        .attach('image', Buffer.from('<svg onload=x>'), {
          filename: 'a.jpg',
          contentType: 'image/jpeg',
        })
        .expect(400);
      expect(scanner.scan).not.toHaveBeenCalled();
    });

    it('ảnh quá 1 MB → 413', async () => {
      const big = Buffer.concat([JPEG, Buffer.alloc(1024 * 1024)]);
      await post().attach('image', big, 'a.jpg').expect(413);
      expect(scanner.scan).not.toHaveBeenCalled();
    });
  });

  describe('quản trị', () => {
    const as = bearer('bizadmin');
    it('tạo máy: cắt khoảng trắng tên, bỏ trường lạ, không lưu đệm link', async () => {
      const res = await call('post', '/attendance-kiosks', as)
        .send({ name: '  Máy 1  ', roomId: R, tokenHash: 'x' })
        .expect(201);
      expect(admin.create).toHaveBeenCalledWith('bizadmin', {
        name: 'Máy 1',
        roomId: R,
        note: null,
      });
      expect(res.headers['cache-control']).toBe('no-store');
    });

    it.each([
      {},
      { name: '   ', roomId: R },
      { name: 'x'.repeat(81), roomId: R },
      { name: 'Máy', roomId: 'A101' },
      { name: 'Máy', roomId: R, note: 'x'.repeat(301) },
      { name: 'Máy', roomId: R, note: 5 },
    ])('tạo máy sai dữ liệu %j → 400', async (body) => {
      await call('post', '/attendance-kiosks', as).send(body).expect(400);
      expect(admin.create).not.toHaveBeenCalled();
    });

    it.each([
      ['  Webcam C930e \r\n số máy 12  ', 'Webcam C930e \n số máy 12'],
      ['   ', null],
      [undefined, null],
      [null, null],
    ])('ghi chú %j → lưu %j', async (note, saved) => {
      await call('patch', `/attendance-kiosks/${K}`, as)
        .send({ name: 'C43AT', roomId: R, note })
        .expect(200);
      expect(admin.update).toHaveBeenCalledWith('bizadmin', K, {
        name: 'C43AT',
        roomId: R,
        note: saved,
      });
    });

    it('sửa thiếu tên → 400', async () => {
      await call('patch', `/attendance-kiosks/${K}`, as)
        .send({ roomId: R })
        .expect(400);
      expect(admin.update).not.toHaveBeenCalled();
    });

    it('tạo lại link, thu hồi, xóa', async () => {
      const res = await call(
        'post',
        `/attendance-kiosks/${K}/renew`,
        as,
      ).expect(201);
      expect(res.body.data).toEqual({ token: TOKEN });
      expect(res.headers['cache-control']).toBe('no-store');
      await call('delete', `/attendance-kiosks/${K}`, as).expect(200);
      expect(admin.revoke).toHaveBeenCalledWith('bizadmin', K);
      expect(admin.remove).not.toHaveBeenCalled();
      await call('post', `/attendance-kiosks/${K}/remove`, as).expect(200);
      expect(admin.remove).toHaveBeenCalledWith('bizadmin', K);
    });

    it.each(['', '24/12/2026', '2026-13-40', "2026-12-24'--"])(
      'lượt quét với ngày sai (%s) → 400',
      async (date) => {
        await call(
          'get',
          `/attendance-kiosks/${K}/scans?date=${encodeURIComponent(date)}`,
          as,
        ).expect(400);
        expect(repo.scans).not.toHaveBeenCalled();
      },
    );

    it('ảnh lượt quét: trả JPEG, không lưu đệm; không còn ảnh → 404', async () => {
      repo.scanPhotoKey.mockResolvedValue('face-profiles/kiosk/1.jpg');
      const url = `/attendance-kiosks/scans/${K}/photo`;
      const res = await call('get', url, as).expect(200);
      expect(res.headers['content-type']).toBe('image/jpeg');
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.body).toEqual(JPEG);
      repo.scanPhotoKey.mockResolvedValue(null);
      await call('get', url, as).expect(404);
      repo.scanPhotoKey.mockResolvedValue('mat');
      storage.downloadFile.mockRejectedValue(new Error('mất file'));
      await call('get', url, as).expect(404);
    });
  });

  it('ảnh lúc quét nằm trong danh sách tự xóa theo hạn', () => {
    expect(SNAPSHOT_ENTITY_TYPES).toContain(KIOSK_PHOTO_ENTITY);
  });
});
