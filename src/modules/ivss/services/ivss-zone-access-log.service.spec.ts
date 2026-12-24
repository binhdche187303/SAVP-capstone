/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return */
import { readFileSync } from 'fs';
import { join } from 'path';
import { Test, TestingModule } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { NotFoundException } from '@nestjs/common';
import { IvssZoneAccessLogService } from './ivss-zone-access-log.service.js';

const ZONE_ID = '097cf988-8976-42d9-a83d-e5a0013022d9';

/**
 * Mirror ivss-room-access-log.service.spec.ts (RAL-001), điều chỉnh: KHÔNG có
 * "toàn hệ thống" (zoneId luôn bắt buộc — chỉ 1 endpoint), KHÔNG có meetingId.
 */
describe('IvssZoneAccessLogService (Zone Access Log — đường B, FIX 2026-08-11)', () => {
  let service: IvssZoneAccessLogService;
  let dsMock: any;
  let captured: Array<{ sql: string; params: any[] }>;

  const isCountQuery = (sql: string) => sql.includes('COUNT(*)');
  const isEventQuery = (sql: string) =>
    sql.includes('FROM iot_device_events') && !isCountQuery(sql);

  const wire = (
    over: { zone?: any[]; events?: any[]; counts?: any } = {},
  ): void => {
    captured = [];
    const events = over.events ?? [];
    const counts = over.counts ?? {
      total: String(events.length),
      matched: String(
        events.filter((e: any) => e.match_state === 'matched').length,
      ),
      unmatched: String(
        events.filter((e: any) => String(e.match_state).startsWith('unmatched'))
          .length,
      ),
    };
    dsMock.manager.query.mockImplementation((sql: string, params: any[]) => {
      captured.push({ sql, params });
      if (sql.includes('FROM zones') && !sql.includes('iot_device_events'))
        return Promise.resolve(
          over.zone ?? [{ zone_name: 'Hành lang tầng 2' }],
        );
      if (isCountQuery(sql)) return Promise.resolve([counts]);
      if (isEventQuery(sql)) return Promise.resolve(events);
      return Promise.resolve([]);
    });
  };

  const evt = (over: any = {}) => ({
    id: 'e1',
    event_time: '2026-07-28T10:45:21.000Z',
    user_id: 'u1',
    full_name: 'Bui Van Long',
    avatar_url: 'https://cdn.example.com/avatars/u1.png',
    email: 'long.bui@example.com',
    department_name: 'IT',
    employee_code: 'NV001',
    direction: 'enter',
    match_state: 'matched',
    similarity: '0.98',
    zone_id: ZONE_ID,
    zone_name: 'Hành lang tầng 2',
    building: null,
    floor: null,
    camera_name: null,
    ...over,
  });

  beforeEach(async () => {
    dsMock = { manager: { query: jest.fn() } };
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        IvssZoneAccessLogService,
        { provide: DataSource, useValue: dsMock },
      ],
    }).compile();
    service = module.get(IvssZoneAccessLogService);
  });

  afterEach(() => jest.clearAllMocks());

  it('status=stranger: chỉ lấy người lạ, tổng phân trang = số người lạ, bộ đếm vẫn cả ngày', async () => {
    wire({ counts: { total: '104', matched: '4', unmatched: '100' } });
    const res = await service.getZoneAccessLog(ZONE_ID, {
      status: 'stranger',
      limit: 9,
    });
    const ev = captured.find((c) => isEventQuery(c.sql))!;
    expect(ev.sql).toContain(`AND NULLIF(e.payload_json->>'userId', '') IS NULL`);
    expect(res.matchedCount).toBe(4);
    expect(res.unmatchedCount).toBe(100);
    expect(res.pagination.total).toBe(100);
    expect(res.pagination.totalPages).toBe(12);
  });

  it('status=matched: chỉ lấy người quen; không truyền status thì không lọc', async () => {
    wire({ counts: { total: '104', matched: '4', unmatched: '100' } });
    const res = await service.getZoneAccessLog(ZONE_ID, { status: 'matched' });
    expect(captured.find((c) => isEventQuery(c.sql))!.sql).toContain(
      `AND NULLIF(e.payload_json->>'userId', '') IS NOT NULL`,
    );
    expect(res.pagination.total).toBe(4);
    wire({ counts: { total: '104', matched: '4', unmatched: '100' } });
    const all = await service.getZoneAccessLog(ZONE_ID, {});
    expect(captured.find((c) => isEventQuery(c.sql))!.sql).not.toContain(
      `IS NOT NULL
        ORDER BY`,
    );
    expect(all.pagination.total).toBe(104);
  });

  // Camera phòng cũng nằm trong khu vực: người quen đi ngang mà không dự họp có matchState
  // 'unmatched_identity' nhưng vẫn là người quen, không được đếm vào "Người lạ".
  it('đếm người quen / người lạ theo danh tính, không theo matchState', async () => {
    wire();
    await service.getZoneAccessLog(ZONE_ID, { date: '2026-07-28' });
    const count = captured.find((c) => isCountQuery(c.sql))!.sql;
    expect(count).toMatch(/WHERE NULLIF\(e\.payload_json->>'userId', ''\) IS NOT NULL\s*\)::text AS matched/);
    expect(count).toMatch(/WHERE NULLIF\(e\.payload_json->>'userId', ''\) IS NULL\s*\)::text AS unmatched/);
  });

  it('danh sách camera của khu vực gồm cả camera phòng khai khu vực trên thiết bị', async () => {
    dsMock.manager.query.mockResolvedValue([{ camera_name: 'T1-1', zone_ids: [ZONE_ID] }]);
    await expect(service.listCameras()).resolves.toEqual([{ name: 'T1-1', zoneIds: [ZONE_ID] }]);
    const sql = dsMock.manager.query.mock.calls[0][0] as string;
    expect(sql).toContain("'ivss.channel_presence_zone_map'");
    expect(sql).toContain("'ivss.channel_zone_map'");
    expect(sql).toContain('JOIN iot_devices');
  });

  it('zone không tồn tại / đã soft-delete → 404 ZONE_NOT_FOUND', async () => {
    wire({ zone: [] });
    await expect(
      service.getZoneAccessLog(ZONE_ID, { date: '2026-07-28' }),
    ).rejects.toThrow(NotFoundException);
  });

  it('map đúng field camelCase + zoneName + date', async () => {
    wire({ events: [evt()] });
    const r = await service.getZoneAccessLog(ZONE_ID, { date: '2026-07-28' });
    expect(r.zoneId).toBe(ZONE_ID);
    expect(r.zoneName).toBe('Hành lang tầng 2');
    expect(r.date).toBe('2026-07-28');
    expect(r.events[0]).toEqual({
      id: 'e1',
      eventTime: '2026-07-28T10:45:21.000Z',
      userId: 'u1',
      fullName: 'Bui Van Long',
      user: {
        avatarUrl: 'https://cdn.example.com/avatars/u1.png',
        email: 'long.bui@example.com',
        department: 'IT',
        employeeCode: 'NV001',
      },
      zoneId: ZONE_ID,
      zoneName: 'Hành lang tầng 2',
      direction: 'enter',
      matchState: 'matched',
      similarity: 0.98, // string từ jsonb → number
      // Họp 20/10: log camera luôn mang thông tin camera/nhóm (null/[] khi thiết bị không xác định).
      deviceId: null,
      deviceCode: null,
      deviceName: null,
      groupNames: [],
      building: null,
      floor: null,
      cameraName: null,
      isStranger: false,
      isUnmatched: false,
    });
  });

  it('userId=null (chưa khớp danh tính) → user object=null, KHÔNG có avatarUrl/email/department rò rỉ', async () => {
    wire({
      events: [
        evt({
          user_id: null,
          full_name: null,
          avatar_url: null,
          email: null,
          department_name: null,
          match_state: 'unmatched_identity',
        }),
      ],
    });
    const r = await service.getZoneAccessLog(ZONE_ID, { date: '2026-07-28' });
    expect(r.events[0].user).toBeNull();
  });

  it('SQL: LEFT JOIN departments d ON d.id = u.department_id + SELECT avatar_url/email/department_name', async () => {
    wire();
    await service.getZoneAccessLog(ZONE_ID, { date: '2026-07-28' });
    const q = captured.find((c) => isEventQuery(c.sql))!;
    expect(q.sql).toContain(
      'LEFT JOIN departments d ON d.id = u.department_id',
    );
    expect(q.sql).toContain('u.avatar_url');
    expect(q.sql).toContain('u.email');
    expect(q.sql).toContain('d.department_name');
  });

  it('đếm matched/unmatched lấy từ COUNT query (toàn bộ kết quả lọc)', async () => {
    wire({
      events: [
        evt({ id: 'e1', match_state: 'matched' }),
        evt({ id: 'e2', match_state: 'matched', direction: 'leave' }),
        evt({ id: 'e3', match_state: 'unmatched_location' }),
        evt({ id: 'e4', match_state: 'unmatched_identity', user_id: null }),
      ],
    });
    const r = await service.getZoneAccessLog(ZONE_ID, { date: '2026-07-28' });
    expect(r.totalEvents).toBe(4);
    expect(r.matchedCount).toBe(2);
    expect(r.unmatchedCount).toBe(2);
  });

  // [FIX 2026-08-15] Trước fix ivss-presence-ingestion.service.ts (matchStateOf() luôn ra
  // 'unmatched_location' cho Zone bất kể danh tính) — matchedCount ở đây LUÔN = 0 dù có bao
  // nhiêu người quen đi qua, vì DB không bao giờ có dòng match_state='matched' cho Zone. Bản
  // thân service này KHÔNG đổi code (chỉ đọc match_state đã lưu) — test này khoá lại đúng
  // hành vi mong đợi SAU khi ingestion ghi đúng 'matched', tránh regression ở tầng đếm.
  it('người quen đi qua Zone (sau fix, ingestion ghi matchState=matched) → matchedCount > 0, KHÔNG còn luôn = 0', async () => {
    wire({
      events: [
        evt({ id: 'e1', match_state: 'matched', user_id: 'u1' }),
        evt({
          id: 'e2',
          match_state: 'matched',
          user_id: 'u2',
          direction: 'leave',
        }),
      ],
    });
    const r = await service.getZoneAccessLog(ZONE_ID, { date: '2026-07-28' });
    expect(r.matchedCount).toBeGreaterThan(0);
    expect(r.matchedCount).toBe(2);
    expect(r.unmatchedCount).toBe(0);
  });

  // ── isStranger (userId==null) vs isUnmatched (matchState unmatched*) — mirror RAL-001 ──
  describe('isStranger (userId==null) vs isUnmatched (matchState unmatched*)', () => {
    it('matched → isStranger=false, isUnmatched=false', async () => {
      wire({ events: [evt({ match_state: 'matched', user_id: 'u1' })] });
      const r = await service.getZoneAccessLog(ZONE_ID, { date: '2026-07-28' });
      expect(r.events[0].isStranger).toBe(false);
      expect(r.events[0].isUnmatched).toBe(false);
    });

    it('unmatched_identity + userId=null → CÓ trong kết quả, isStranger=true, fullName=null, isUnmatched=true (người lạ hiển thị đúng như đã confirm ở RoomAccessLogs)', async () => {
      wire({
        events: [
          evt({
            match_state: 'unmatched_identity',
            user_id: null,
            full_name: null,
          }),
        ],
      });
      const r = await service.getZoneAccessLog(ZONE_ID, { date: '2026-07-28' });
      expect(r.events).toHaveLength(1); // KHÔNG bị lọc bỏ
      expect(r.events[0].isStranger).toBe(true);
      expect(r.events[0].fullName).toBeNull();
      expect(r.events[0].isUnmatched).toBe(true);
    });

    it('unmatched_location + userId có giá trị → isStranger=false, fullName=tên thật, isUnmatched=true', async () => {
      wire({
        events: [
          evt({
            match_state: 'unmatched_location',
            user_id: 'u1',
            full_name: 'Bui Van Long',
          }),
        ],
      });
      const r = await service.getZoneAccessLog(ZONE_ID, { date: '2026-07-28' });
      expect(r.events[0].isStranger).toBe(false);
      expect(r.events[0].fullName).toBe('Bui Van Long');
      expect(r.events[0].isUnmatched).toBe(true);
    });

    it('1 event matched + 1 stranger (userId null) → isStranger đúng từng dòng (CẢ người quen lẫn người lạ cùng xuất hiện)', async () => {
      wire({
        events: [
          evt({ id: 'ok', match_state: 'matched', user_id: 'u1' }),
          evt({
            id: 'stranger',
            match_state: 'unmatched_identity',
            user_id: null,
            full_name: null,
          }),
        ],
      });
      const r = await service.getZoneAccessLog(ZONE_ID, { date: '2026-07-28' });
      expect(r.events.map((e) => e.isStranger)).toEqual([false, true]);
    });
  });

  it('event chưa khớp danh tính (userId/full_name null) VẪN được trả, không loại', async () => {
    wire({
      events: [
        evt({
          id: 'e9',
          user_id: null,
          full_name: null,
          match_state: 'unmatched_identity',
          similarity: null,
        }),
      ],
    });
    const r = await service.getZoneAccessLog(ZONE_ID, { date: '2026-07-28' });
    expect(r.totalEvents).toBe(1);
    expect(r.events[0].userId).toBeNull();
    expect(r.events[0].fullName).toBeNull();
    expect(r.events[0].similarity).toBeNull();
    expect(r.events[0].isStranger).toBe(true);
  });

  it('SQL: lọc đúng event_type/zone_id + biên ngày [date, date+1) THEO GIỜ VN', async () => {
    wire();
    await service.getZoneAccessLog(ZONE_ID, { date: '2026-07-28' });
    const q = captured.find((c) => isEventQuery(c.sql))!;
    expect(q.sql).toContain(
      "e.event_time >= ($2::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')",
    );
    expect(q.sql).toContain(
      "(($5::date + interval '1 day')::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')",
    );
    // Chặn hồi quy (mirror RAL-001): KHÔNG $2::date trần, KHÔNG thiếu ::timestamp.
    expect(q.sql).not.toMatch(/event_time\s*>=\s*\$2::date\s/);
    expect(q.sql).not.toMatch(/\$2::date AT TIME ZONE/);
    expect(q.sql).toContain('($3::uuid IS NULL OR e.zone_id = $3::uuid)');
    expect(q.sql).toContain('LEFT JOIN users u');
    expect(q.params.slice(0, 5)).toEqual([
      'ivss_face_event',
      '2026-07-28',
      ZONE_ID,
      null,
      '2026-07-28',
    ]);
  });

  it('from/to: lọc theo khoảng ngày [from, to+1) giờ VN; from > to → 400', async () => {
    wire();
    const r = await service.getZoneAccessLog(ZONE_ID, {
      from: '2026-07-01',
      to: '2026-07-28',
    });
    const q = captured.find((c) => isEventQuery(c.sql))!;
    expect(q.params[1]).toBe('2026-07-01');
    expect(q.params[4]).toBe('2026-07-28');
    expect(r.from).toBe('2026-07-01');
    expect(r.to).toBe('2026-07-28');
    await expect(
      service.getZoneAccessLog(ZONE_ID, {
        from: '2026-07-28',
        to: '2026-07-01',
      }),
    ).rejects.toMatchObject({ response: { code: 'INVALID_DATE_RANGE' } });
  });

  it('thiếu date → tự dùng hôm nay (YYYY-MM-DD)', async () => {
    wire();
    const r = await service.getZoneAccessLog(ZONE_ID);
    expect(r.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const q = captured.find((c) => isEventQuery(c.sql))!;
    expect(q.params[1]).toBe(r.date);
  });

  // ── phân trang — LIMIT/OFFSET ở $9/$10 ($6..$8 = fromTime/toTime/cameras) ──
  describe('phân trang', () => {
    it('mặc định page=1 limit=20 → LIMIT/OFFSET đúng', async () => {
      wire();
      const r = await service.getZoneAccessLog(ZONE_ID, { date: '2026-07-28' });
      const q = captured.find((c) => isEventQuery(c.sql))!;
      expect(q.sql).toContain('LIMIT $10 OFFSET $11');
      expect(q.params[9]).toBe(20);
      expect(q.params[10]).toBe(0);
      expect(r.pagination).toEqual({
        page: 1,
        limit: 20,
        total: 0,
        totalPages: 0,
      });
    });

    it('page=3 limit=10 → OFFSET 20, totalPages tính từ total của COUNT', async () => {
      wire({
        events: [evt()],
        counts: { total: '45', matched: '40', unmatched: '5' },
      });
      const r = await service.getZoneAccessLog(ZONE_ID, {
        date: '2026-07-28',
        page: 3,
        limit: 10,
      });
      const q = captured.find((c) => isEventQuery(c.sql))!;
      expect(q.params[9]).toBe(10);
      expect(q.params[10]).toBe(20);
      expect(r.pagination).toEqual({
        page: 3,
        limit: 10,
        total: 45,
        totalPages: 5,
      });
      expect(r.totalEvents).toBe(45);
      expect(r.events).toHaveLength(1);
    });
  });

  // ── search theo users.full_name — mirror RAL-001 ──────────────────────────
  describe('search theo users.full_name', () => {
    it('có search → truyền vào param $4, SQL dùng ILIKE', async () => {
      wire();
      await service.getZoneAccessLog(ZONE_ID, {
        date: '2026-07-28',
        search: 'Long',
      });
      const q = captured.find((c) => isEventQuery(c.sql))!;
      expect(q.params[3]).toBe('Long');
      expect(q.sql).toContain("u.full_name ILIKE '%' || $4::text || '%'");
    });

    it('search rỗng/chỉ khoảng trắng → coi như không lọc (param null)', async () => {
      wire();
      await service.getZoneAccessLog(ZONE_ID, {
        date: '2026-07-28',
        search: '   ',
      });
      const q = captured.find((c) => isEventQuery(c.sql))!;
      expect(q.params[3]).toBeNull();
    });
  });

  // ── Timezone của mặc định "hôm nay" (EC2 chạy UTC) — mirror RAL-001 ────────
  describe('todayStr() theo giờ VN', () => {
    afterEach(() => jest.useRealTimers());

    it('02:00 giờ VN (=19:00 UTC hôm trước) → trả NGÀY HÔM NAY theo VN, KHÔNG phải hôm qua', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-07-28T19:00:00Z'));
      wire();
      const r = await service.getZoneAccessLog(ZONE_ID);
      expect(r.date).toBe('2026-07-29');
    });

    it('chặn hồi quy: KHÔNG dùng getFullYear/getMonth/getDate theo giờ process', () => {
      const src = readFileSync(
        join(__dirname, 'ivss-zone-access-log.service.ts'),
        'utf8',
      );
      expect(src).not.toMatch(/getFullYear\(\)/);
      expect(src).not.toMatch(/getMonth\(\)/);
      expect(src).not.toMatch(/getDate\(\)/);
      expect(src).toContain("Intl.DateTimeFormat('en-CA'");
      expect(src).toContain('timeZone: BUSINESS_TIMEZONE');
    });
  });

  it('ngày không có dữ liệu → mảng rỗng, các count = 0 (KHÔNG lỗi)', async () => {
    wire({ events: [] });
    const r = await service.getZoneAccessLog(ZONE_ID, { date: '2026-01-01' });
    expect(r.events).toEqual([]);
    expect(r.totalEvents).toBe(0);
    expect(r.matchedCount).toBe(0);
    expect(r.unmatchedCount).toBe(0);
  });

  describe('zoneId = null → tất cả khu vực', () => {
    it('không kiểm zone riêng (không 404), JOIN zones loại khu vực xóa mềm, param zone = null', async () => {
      wire({ zone: [] });
      const res = await service.getZoneAccessLog(null, { date: '2026-12-10' });
      expect(
        captured.some(
          (c) => c.sql.includes('FROM zones') && !c.sql.includes('iot_device_events'),
        ),
      ).toBe(false);
      const ev = captured.find((c) => isEventQuery(c.sql))!;
      expect(ev.sql).toContain('JOIN zones z ON z.id = e.zone_id AND z.deleted_at IS NULL');
      expect(ev.params[2]).toBeNull();
      expect(res.zoneId).toBeNull();
      expect(res.zoneName).toBeNull();
    });

    it('mỗi event mang zoneId/zoneName/building/floor từ dòng SQL', async () => {
      wire({
        events: [
          evt({ zone_id: 'z-a1', zone_name: 'Khối A1 – Lầu 1', building: 'A1', floor: '1' }),
        ],
      });
      const res = await service.getZoneAccessLog(null, { date: '2026-12-10' });
      expect(res.events[0]).toMatchObject({
        zoneId: 'z-a1',
        zoneName: 'Khối A1 – Lầu 1',
        building: 'A1',
        floor: '1',
      });
    });
  });

  describe('Tìm gần đây: lọc giờ + camera, cameraName', () => {
    it('fromTime/toTime → bind $6/$7 timestamptz', async () => {
      wire({ events: [] });
      await service.getZoneAccessLog(null, {
        from: '2026-12-09',
        to: '2026-12-09',
        fromTime: '2026-12-09T03:34:26.000Z',
        toTime: '2026-12-09T03:34:36.000Z',
      });
      const ev = captured.find((c) => isEventQuery(c.sql))!;
      expect(ev.sql).toContain('e.event_time >= $6::timestamptz');
      expect(ev.sql).toContain('e.event_time <= $7::timestamptz');
      expect(ev.params[5]).toBe('2026-12-09T03:34:26.000Z');
      expect(ev.params[6]).toBe('2026-12-09T03:34:36.000Z');
    });

    it('cameras → lọc kênh qua hgvision.camera_channel_map, ANY($8::text[])', async () => {
      wire({ events: [] });
      await service.getZoneAccessLog(null, { cameras: ['T1-3'] });
      const ev = captured.find((c) => isEventQuery(c.sql))!;
      expect(ev.sql).toContain('ANY($8::text[])');
      expect(ev.sql).toContain('hgvision.camera_channel_map');
      expect(ev.params[7]).toEqual(['T1-3']);
    });

    it('không truyền → $6..$9 null; LIMIT/OFFSET là $10/$11', async () => {
      wire({ events: [] });
      await service.getZoneAccessLog(null, { limit: 9, page: 2 });
      const ev = captured.find((c) => isEventQuery(c.sql))!;
      expect(ev.params.slice(5, 9)).toEqual([null, null, null, null]);
      expect(ev.sql).toContain('LIMIT $10 OFFSET $11');
      expect(ev.params.slice(9)).toEqual([9, 9]);
    });

    it('cameras rỗng → coi như không lọc (null)', async () => {
      wire({ events: [] });
      await service.getZoneAccessLog(null, { cameras: [] });
      const ev = captured.find((c) => isEventQuery(c.sql))!;
      expect(ev.params[7]).toBeNull();
    });

    it('map camera_name → cameraName', async () => {
      wire({ events: [evt({ camera_name: 'T1-3' })] });
      const r = await service.getZoneAccessLog(null, {});
      expect(r.events[0].cameraName).toBe('T1-3');
    });

    it('listCameras: trả tên camera trong map kèm khu vực của từng camera', async () => {
      dsMock.manager.query.mockResolvedValue([
        { camera_name: 'G-1', zone_ids: ['z1'] },
        { camera_name: 'T1-3', zone_ids: [] },
      ]);
      await expect(service.listCameras()).resolves.toEqual([
        { name: 'G-1', zoneIds: ['z1'] },
        { name: 'T1-3', zoneIds: [] },
      ]);
      expect(dsMock.manager.query.mock.calls[0][0]).toContain(
        'hgvision.camera_channel_map',
      );
    });
  });

  describe('lọc đúng 1 người (userId) — tránh lẫn người trùng tên', () => {
    it('userId → bind $9 uuid, lọc theo u.id', async () => {
      wire({ events: [] });
      await service.getZoneAccessLog(null, {
        userId: '1ec3e828-f65a-47db-b0b3-0a8618563970',
      });
      const ev = captured.find((c) => isEventQuery(c.sql))!;
      expect(ev.sql).toContain('($9::uuid IS NULL OR u.id = $9::uuid)');
      expect(ev.params[8]).toBe('1ec3e828-f65a-47db-b0b3-0a8618563970');
      const cnt = captured.find((c) => isCountQuery(c.sql))!;
      expect(cnt.params[8]).toBe('1ec3e828-f65a-47db-b0b3-0a8618563970');
    });
  });
});
