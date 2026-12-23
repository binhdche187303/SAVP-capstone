import { HttpException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { DataSource } from 'typeorm';
import { HgvisionError } from '../../hgvision/hgvision.client.js';
import type { HgvisionClient } from '../../hgvision/hgvision.client.js';
import type { RedisService } from '../../redis/redis.service.js';
import type { StorageService } from '../../storage/storage.service.js';
import type { WebsocketService } from '../../websocket/websocket.service.js';
import type {
  AttendanceKioskRepository,
  KioskRecord,
} from '../attendance-kiosk.repository.js';
import type { Kiosk, KioskMeeting } from '../attendance-kiosk.types.js';
import { KioskScanService } from './kiosk-scan.service.js';

const at = (t: string) => new Date(`2026-12-24T${t}:00+07:00`);
const kiosk: Kiosk = { id: 'k1', name: 'Máy', roomId: 'r1', roomName: 'A101' };
const photo = Buffer.from('anh');
const meet = (id: string, start: string, end: string): KioskMeeting => ({
  id,
  title: id,
  hostName: null,
  startTime: at(start),
  endTime: at(end),
  actualEndTime: null,
  status: 'scheduled',
  attendanceEnabled: true,
  arrived: 0,
  total: 3,
});

function setup() {
  /** Danh sách mời: cuộc họp → mã cán bộ. */
  const invited: Record<string, string[]> = { A: ['CB01'], B: ['CB02'] };
  const records = new Map<string, KioskRecord>();
  const written: unknown[][] = [];
  const query = jest.fn((sql: string, p: unknown[] = []) => {
    if (sql.includes('late_grace_minutes'))
      return Promise.resolve([{ config_value: '5' }]);
    if (sql.includes('INSERT INTO attendance_records')) {
      const key = `${String(p[0])}:${String(p[1])}`;
      if (records.has(key)) return Promise.resolve([]);
      written.push(p);
      records.set(key, {
        id: `rec-${key}`,
        isPresent: true,
        confirmed: false,
        checkInTime: p[2] as Date,
      });
      return Promise.resolve([{ id: `rec-${key}` }]);
    }
    return Promise.resolve([]);
  });
  const ds = {
    manager: { query },
    transaction: (cb: (m: { query: typeof query }) => unknown) => cb({ query }),
  };
  const repo = {
    roomMeetings: jest.fn(() =>
      Promise.resolve([
        meet('A', '08:00', '09:00'),
        meet('B', '09:00', '10:00'),
      ]),
    ),
    findInvitee: jest.fn((ident: string, ids: string[]) => {
      const meetingId = ids.find((id) => invited[id]?.includes(ident));
      return Promise.resolve(
        meetingId
          ? { meetingId, userId: `u-${ident}`, fullName: `Tên ${ident}` }
          : null,
      );
    }),
    findRecord: jest.fn((m: string, u: string) =>
      Promise.resolve(records.get(`${m}:${u}`) ?? null),
    ),
    seenAgain: jest.fn(() => Promise.resolve()),
    markPresent: jest.fn(() => Promise.resolve(true)),
    addEvent: jest.fn(() => Promise.resolve()),
    addScan: jest.fn(() => Promise.resolve()),
  };
  const hg = {
    searchFace: jest.fn(() =>
      Promise.resolve({
        faceCount: 1,
        matches: [{ faceIdent: 'CB01', score: 0.82 }],
      }),
    ),
  };
  const see = (ident: string, score = 0.82) =>
    hg.searchFace.mockResolvedValue({
      faceCount: 1,
      matches: [{ faceIdent: ident, score }],
    });
  let count = 0;
  const redis = {
    incr: jest.fn(() => Promise.resolve(++count)),
    expire: jest.fn(() => Promise.resolve()),
  };
  const ws = { emitToRoom: jest.fn() };
  const storage = {
    saveFile: jest.fn(() =>
      Promise.resolve({
        storageKey: 'face-profiles/kiosk/1.jpg',
        sizeBytes: 3,
      }),
    ),
    getDriver: () => 'local',
  };
  const config = { get: (_k: string, def?: unknown) => def };
  const service = new KioskScanService(
    repo as unknown as AttendanceKioskRepository,
    hg as unknown as HgvisionClient,
    redis as unknown as RedisService,
    ws as unknown as WebsocketService,
    storage as unknown as StorageService,
    ds as unknown as DataSource,
    config as unknown as ConfigService,
  );
  return {
    service,
    repo,
    hg,
    see,
    redis,
    ws,
    storage,
    records,
    written,
    invited,
    scan: (time: string) => service.scan(kiosk, photo, at(time)),
  };
}
const codeOf = (p: Promise<unknown>) =>
  p.then(
    () => 'ok',
    (e: HttpException) =>
      (e.getResponse() as { error: { code: string } }).error.code,
  );

describe('KioskScanService.scan', () => {
  it('đúng người, đúng giờ: ghi điểm danh, sự kiện, ảnh và báo cho trang live', async () => {
    const t = setup();
    expect(await t.scan('07:45')).toEqual({
      outcome: 'checked_in',
      name: 'Tên CB01',
      at: at('07:45'),
      lateMinutes: 0,
    });
    expect(t.written).toEqual([
      ['A', 'u-CB01', at('07:45'), false, 0, 'present', at('07:45'), 'kiosk'],
    ]);
    expect(t.repo.addEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        meetingId: 'A',
        userId: 'u-CB01',
        roomId: 'r1',
        eventType: 'check_in',
      }),
    );
    expect(t.storage.saveFile).toHaveBeenCalledWith(
      expect.objectContaining({ buffer: photo, folder: 'face-profiles/kiosk' }),
    );
    expect(t.repo.addScan).toHaveBeenCalledWith(
      expect.objectContaining({ kioskId: 'k1', meetingId: 'A', score: 0.82 }),
    );
    expect(t.ws.emitToRoom).toHaveBeenCalledWith(
      'meeting:A',
      'meeting.attendance.updated',
      {
        meetingId: 'A',
        userId: 'u-CB01',
        attendanceStatus: 'present',
        checkInTime: at('07:45').toISOString(),
      },
    );
  });

  it.each([
    ['08:05', 0],
    ['08:06', 6],
  ])('trễ tính theo cùng ân hạn 5 phút: %s → %s phút', async (time, late) => {
    const t = setup();
    expect(await t.scan(time)).toMatchObject({ lateMinutes: late });
  });

  it('quét lại sau giờ: báo giờ đã vào, không thành trễ, không thêm ảnh', async () => {
    const t = setup();
    await t.scan('07:45');
    expect(await t.scan('08:30')).toEqual({
      outcome: 'already',
      name: 'Tên CB01',
      at: at('07:45'),
    });
    expect(t.written).toHaveLength(1);
    expect(t.repo.seenAgain).toHaveBeenCalledWith('rec-A:u-CB01', at('08:30'));
    expect(t.storage.saveFile).toHaveBeenCalledTimes(1);
    expect(t.ws.emitToRoom).toHaveBeenCalledTimes(1);
  });

  it('camera ghi chen vào giữa lúc kiểm tra và lúc chèn → already', async () => {
    const t = setup();
    t.repo.findRecord.mockResolvedValueOnce(null);
    t.records.set('A:u-CB01', {
      id: 'cam',
      isPresent: true,
      confirmed: false,
      checkInTime: at('07:44'),
    });
    expect(await t.scan('07:45')).toMatchObject({
      outcome: 'already',
      at: at('07:44'),
    });
    expect(t.repo.addScan).not.toHaveBeenCalled();
  });

  it('chỉ dự cuộc sau, quét khi cuộc trước chưa xong → ghi cuộc sau', async () => {
    const t = setup();
    t.see('CB02');
    expect(await t.scan('08:50')).toMatchObject({
      outcome: 'checked_in',
      lateMinutes: 0,
    });
    expect(t.written[0][0]).toBe('B');
    expect(t.repo.findInvitee).toHaveBeenCalledWith('CB02', ['A', 'B']);
  });

  it('bản ghi vắng chưa ai xác nhận → thành có mặt', async () => {
    const t = setup();
    t.records.set('A:u-CB01', {
      id: 'v1',
      isPresent: false,
      confirmed: false,
      checkInTime: null,
    });
    expect(await t.scan('08:10')).toMatchObject({
      outcome: 'checked_in',
      lateMinutes: 10,
    });
    expect(t.repo.markPresent).toHaveBeenCalledWith('v1', {
      at: at('08:10'),
      isLate: true,
      lateMinutes: 10,
    });
  });

  it('chủ trì đã sửa tay thành vắng → locked, không đổi gì', async () => {
    const t = setup();
    t.records.set('A:u-CB01', {
      id: 'v1',
      isPresent: false,
      confirmed: true,
      checkInTime: null,
    });
    expect(await t.scan('08:10')).toEqual({ outcome: 'locked' });
    expect(t.repo.markPresent).not.toHaveBeenCalled();
    expect(t.written).toEqual([]);
    expect(t.storage.saveFile).not.toHaveBeenCalled();
  });

  it('người ngoài danh sách: không có tên trong kết quả, không lưu ảnh', async () => {
    const t = setup();
    t.see('CB99');
    expect(await t.scan('08:10')).toEqual({ outcome: 'not_invited' });
    expect(t.storage.saveFile).not.toHaveBeenCalled();
    expect(t.written).toEqual([]);
  });

  it('không nhận ra: không tra danh sách, không lưu ảnh', async () => {
    const t = setup();
    t.see('CB01', 0.4);
    expect(await t.scan('08:10')).toEqual({ outcome: 'unknown' });
    expect(t.repo.findInvitee).not.toHaveBeenCalled();
    expect(t.storage.saveFile).not.toHaveBeenCalled();
  });

  it('ngoài giờ hoặc máy chưa có phòng → no_meeting, không gửi ảnh đi đâu', async () => {
    const t = setup();
    expect(await t.scan('07:00')).toEqual({ outcome: 'no_meeting' });
    expect(
      await t.service.scan({ ...kiosk, roomId: null }, photo, at('08:10')),
    ).toEqual({ outcome: 'no_meeting' });
    expect(t.hg.searchFace).not.toHaveBeenCalled();
  });

  it.each([0, 401, 500, 503])(
    'HGVision lỗi %s → KIOSK_RECOGNITION_DOWN',
    async (status) => {
      const t = setup();
      t.hg.searchFace.mockRejectedValue(new HgvisionError('x', status));
      expect(await codeOf(t.scan('08:10'))).toBe('KIOSK_RECOGNITION_DOWN');
      expect(t.written).toEqual([]);
    },
  );

  it.each([400, 422])(
    'HGVision chê ảnh (%s, ví dụ không thấy mặt) → unknown',
    async (status) => {
      const t = setup();
      t.hg.searchFace.mockRejectedValue(new HgvisionError('x', status));
      expect(await t.scan('08:10')).toEqual({ outcome: 'unknown' });
    },
  );

  it('lưu ảnh, ghi sự kiện hay báo live lỗi thì vẫn điểm danh thành công', async () => {
    const t = setup();
    t.storage.saveFile.mockRejectedValue(new Error('đầy ổ'));
    t.repo.addEvent.mockRejectedValue(new Error('DB'));
    t.ws.emitToRoom.mockImplementation(() => {
      throw new Error('WS');
    });
    expect(await t.scan('08:00')).toMatchObject({ outcome: 'checked_in' });
    expect(t.repo.addScan).toHaveBeenCalledWith(
      expect.objectContaining({ mediaFileId: null }),
    );
  });

  it('quá 40 lượt trong một phút → KIOSK_BUSY, không gọi HGVision nữa', async () => {
    const t = setup();
    for (let i = 0; i < 40; i++) await t.scan('08:10');
    expect(await codeOf(t.scan('08:10'))).toBe('KIOSK_BUSY');
    expect(t.hg.searchFace).toHaveBeenCalledTimes(40);
    expect(t.redis.expire).toHaveBeenCalledWith(expect.any(String), 60);
  });

  it('mỗi phút đếm riêng: lỡ không đặt được hạn cho bộ đếm thì phút sau vẫn quét được', async () => {
    const t = setup();
    await t.scan('08:10');
    await t.scan('08:11');
    const keys = (t.redis.incr.mock.calls as unknown as [string][]).flat();
    expect(new Set(keys).size).toBe(2);
  });

  it('Redis hỏng thì vẫn điểm danh được', async () => {
    const t = setup();
    t.redis.incr.mockRejectedValue(new Error('redis'));
    expect(await t.scan('08:00')).toMatchObject({ outcome: 'checked_in' });
  });
});
