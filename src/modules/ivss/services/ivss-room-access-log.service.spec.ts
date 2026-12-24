/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return */
import { readFileSync } from 'fs';
import { join } from 'path';
import { Test, TestingModule } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { NotFoundException } from '@nestjs/common';
import { IvssRoomAccessLogService } from './ivss-room-access-log.service.js';

const ROOM_ID = '097cf988-8976-42d9-a83d-e5a0013022d9';

describe('IvssRoomAccessLogService (RAL-001 / Màn 2 + ALS-002)', () => {
  let service: IvssRoomAccessLogService;
  let dsMock: any;
  let captured: Array<{ sql: string; params: any[] }>;

  /** Câu gọn: mọi lượt trong ngày theo bộ lọc, chưa có tên người/phòng/camera. */
  const isScanQuery = (sql: string) => sql.includes('AS at_ms');
  /** Câu chi tiết: chỉ các lượt của trang đang xem. */
  const isDetailQuery = (sql: string) => sql.includes('= ANY($1::uuid[])');

  /** `day` = mọi lượt trong ngày; câu chi tiết chỉ trả các lượt được hỏi, như DB thật. */
  const wire = (over: { room?: any[]; events?: any[] } = {}): void => {
    captured = [];
    const events = over.events ?? [];
    dsMock.manager.query.mockImplementation((sql: string, params: any[]) => {
      captured.push({ sql, params });
      if (sql.includes('FROM rooms') && !sql.includes('iot_device_events'))
        return Promise.resolve(over.room ?? [{ room_name: 'Phòng A102' }]);
      if (isScanQuery(sql))
        return Promise.resolve(
          events.map((e: any) => ({
            id: e.id,
            at_ms: String(new Date(e.event_time).getTime()),
            room_id: e.room_id,
            direction: e.direction,
            is_matched: e.match_state === 'matched',
            is_unmatched: String(e.match_state).startsWith('unmatched'),
            is_stranger: e.user_id === null,
            has_score: e.similarity !== null,
          })),
        );
      if (isDetailQuery(sql))
        return Promise.resolve(
          events.filter((e: any) => params[0].includes(e.id)).reverse(),
        );
      return Promise.resolve([]);
    });
  };
  const scan = () => captured.find((c) => isScanQuery(c.sql))!;
  const detail = () => captured.find((c) => isDetailQuery(c.sql))!;

  const evt = (over: any = {}) => ({
    id: 'e1',
    event_time: '2026-07-28T10:45:21.000Z',
    user_id: 'u1',
    full_name: 'Bui Van Long',
    avatar_url: 'https://cdn.example.com/avatars/u1.png',
    email: 'long.bui@example.com',
    department_name: 'IT',
    room_id: ROOM_ID,
    room_name: 'Phòng A102',
    direction: 'enter',
    match_state: 'matched',
    similarity: '0.98',
    meeting_id: 'mt1',
    ...over,
  });

  beforeEach(async () => {
    dsMock = { manager: { query: jest.fn() } };
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        IvssRoomAccessLogService,
        { provide: DataSource, useValue: dsMock },
      ],
    }).compile();
    service = module.get(IvssRoomAccessLogService);
  });

  afterEach(() => jest.clearAllMocks());

  it('phòng không tồn tại / đã soft-delete → 404 ROOM_NOT_FOUND', async () => {
    wire({ room: [] });
    await expect(
      service.getRoomAccessLog(ROOM_ID, { date: '2026-07-28' }),
    ).rejects.toThrow(NotFoundException);
  });

  it('map đúng field camelCase + roomName + date', async () => {
    wire({ events: [evt()] });
    const r = await service.getRoomAccessLog(ROOM_ID, { date: '2026-07-28' });
    expect(r.roomId).toBe(ROOM_ID);
    expect(r.roomName).toBe('Phòng A102');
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
      },
      roomId: ROOM_ID,
      roomName: 'Phòng A102',
      direction: 'enter',
      matchState: 'matched',
      similarity: 0.98, // string từ jsonb → number
      meetingId: 'mt1',
      meetingTitle: null,
      // Họp 20/10: log camera luôn mang thông tin camera/khu vực/nhóm.
      deviceId: null,
      deviceCode: null,
      deviceName: null,
      zoneName: null,
      groupNames: [],
      isStranger: false,
      isUnmatched: false,
    });
  });

  // [FE-2026-08-09] user{avatarUrl,email,department} — KHÔNG có phone/role (xem DTO comment).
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
    const r = await service.getRoomAccessLog(ROOM_ID, { date: '2026-07-28' });
    expect(r.events[0].user).toBeNull();
  });

  it('SQL: LEFT JOIN departments d ON d.id = u.department_id + SELECT avatar_url/email/department_name', async () => {
    wire({ events: [evt()] });
    await service.getRoomAccessLog(ROOM_ID, { date: '2026-07-28' });
    const q = detail();
    expect(q.sql).toContain(
      'LEFT JOIN departments d ON d.id = u.department_id',
    );
    expect(q.sql).toContain('u.avatar_url');
    expect(q.sql).toContain('u.email');
    expect(q.sql).toContain('d.department_name');
  });

  it('đếm matched/unmatched trên toàn bộ kết quả lọc', async () => {
    wire({
      events: [
        evt({ id: 'e1', match_state: 'matched' }),
        evt({ id: 'e2', match_state: 'matched', direction: 'leave' }),
        evt({ id: 'e3', match_state: 'unmatched_location' }),
        evt({ id: 'e4', match_state: 'unmatched_identity', user_id: null }),
      ],
    });
    const r = await service.getRoomAccessLog(ROOM_ID, { date: '2026-07-28' });
    expect(r.totalEvents).toBe(4);
    expect(r.matchedCount).toBe(2);
    expect(r.unmatchedCount).toBe(2);
  });

  // ── ALS-002: isStranger ĐỔI NGHĨA (userId==null), isUnmatched giữ nghĩa cũ ──
  describe('isStranger (userId==null) vs isUnmatched (matchState unmatched*)', () => {
    it('matched → isStranger=false, isUnmatched=false', async () => {
      wire({ events: [evt({ match_state: 'matched', user_id: 'u1' })] });
      const r = await service.getRoomAccessLog(ROOM_ID, {
        date: '2026-07-28',
      });
      expect(r.events[0].isStranger).toBe(false);
      expect(r.events[0].isUnmatched).toBe(false);
    });

    it('unmatched_identity + userId=null → CÓ trong kết quả, isStranger=true, fullName=null, isUnmatched=true', async () => {
      wire({
        events: [
          evt({
            match_state: 'unmatched_identity',
            user_id: null,
            full_name: null,
          }),
        ],
      });
      const r = await service.getRoomAccessLog(ROOM_ID, {
        date: '2026-07-28',
      });
      expect(r.events).toHaveLength(1); // KHÔNG bị lọc bỏ
      expect(r.events[0].isStranger).toBe(true);
      expect(r.events[0].fullName).toBeNull();
      expect(r.events[0].isUnmatched).toBe(true);
    });

    it('unmatched_location + userId có giá trị → CÓ trong kết quả, isStranger=false, fullName=tên thật, isUnmatched=true', async () => {
      wire({
        events: [
          evt({
            match_state: 'unmatched_location',
            user_id: 'u1',
            full_name: 'Bui Van Long',
          }),
        ],
      });
      const r = await service.getRoomAccessLog(ROOM_ID, {
        date: '2026-07-28',
      });
      expect(r.events).toHaveLength(1);
      // Đây chính là điểm ĐỔI so với bản cũ (cũ: startsWith('unmatched') → true).
      expect(r.events[0].isStranger).toBe(false);
      expect(r.events[0].fullName).toBe('Bui Van Long');
      // Ngữ nghĩa cũ vẫn giữ nguyên ở isUnmatched cho FE đang dùng.
      expect(r.events[0].isUnmatched).toBe(true);
    });

    it('unmatched_both + userId=null → CÓ trong kết quả, isStranger=true, isUnmatched=true', async () => {
      wire({
        events: [
          evt({
            match_state: 'unmatched_both',
            user_id: null,
            full_name: null,
          }),
        ],
      });
      const r = await service.getRoomAccessLog(ROOM_ID, {
        date: '2026-07-28',
      });
      expect(r.events).toHaveLength(1);
      expect(r.events[0].isStranger).toBe(true);
      expect(r.events[0].fullName).toBeNull();
      expect(r.events[0].isUnmatched).toBe(true);
    });

    it('1 event matched + 1 stranger (userId null) → isStranger đúng từng dòng', async () => {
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
      const r = await service.getRoomAccessLog(ROOM_ID, {
        date: '2026-07-28',
      });
      expect(r.events.map((e) => e.isStranger)).toEqual([false, true]);
    });

    it('4 matchState trộn lẫn → tổng số dòng TRƯỚC/SAU fix bằng nhau (không lọc bớt/thêm)', async () => {
      const mixed = [
        evt({ id: 'e1', match_state: 'matched', user_id: 'u1' }),
        evt({
          id: 'e2',
          match_state: 'unmatched_identity',
          user_id: null,
          full_name: null,
        }),
        evt({ id: 'e3', match_state: 'unmatched_location', user_id: 'u2' }),
        evt({
          id: 'e4',
          match_state: 'unmatched_both',
          user_id: null,
          full_name: null,
        }),
      ];
      wire({ events: mixed });
      const r = await service.getRoomAccessLog(ROOM_ID, {
        date: '2026-07-28',
      });
      // WHERE clause KHÔNG đổi → số dòng SQL trả về = số dòng events truyền vào.
      expect(r.events).toHaveLength(mixed.length);
      expect(r.events.map((e) => e.id)).toEqual(['e1', 'e2', 'e3', 'e4']);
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
    const r = await service.getRoomAccessLog(ROOM_ID, { date: '2026-07-28' });
    expect(r.totalEvents).toBe(1);
    expect(r.events[0].userId).toBeNull();
    expect(r.events[0].fullName).toBeNull();
    expect(r.events[0].similarity).toBeNull();
    expect(r.events[0].isStranger).toBe(true);
  });

  it('SQL: lọc đúng event_type/room_id + biên ngày [date, date+1) THEO GIỜ VN', async () => {
    wire();
    await service.getRoomAccessLog(ROOM_ID, { date: '2026-07-28' });
    const q = scan();
    // ⚠ RDS chạy UTC — biên ngày PHẢI ép Asia/Ho_Chi_Minh, nếu không event buổi tối
    // giờ VN rơi nhầm sang ngày hôm sau.
    expect(q.sql).toContain(
      "e.event_time >= ($1::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')",
    );
    expect(q.sql).toContain(
      "(($1::date + interval '1 day')::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')",
    );
    // Chặn hồi quy 1: KHÔNG quay lại $1::date trần (phụ thuộc TZ phiên DB).
    expect(q.sql).not.toMatch(/event_time\s*>=\s*\$1::date\s/);
    // Chặn hồi quy 2: KHÔNG bỏ ::timestamp. Thiếu nó, Postgres ép date→timestamptz
    // rồi AT TIME ZONE chạy ngược chiều → biên lệch +7h SAI HƯỚNG (đã kiểm bằng psql).
    expect(q.sql).not.toMatch(/\$1::date AT TIME ZONE/);
    expect(q.sql).toContain('LEFT JOIN users u');
    // Mỗi loại sự kiện một nhánh riêng để dùng được chỉ mục theo loại + thời gian.
    expect(q.sql).toContain("e.event_type = 'ivss_face_event'");
    expect(q.sql).toContain("e.event_type = 'camera_face_event'");
    expect(q.params.slice(0, 4)).toEqual([
      '2026-07-28',
      ROOM_ID,
      null,
      null,
    ]);
  });

  it('thiếu date → tự dùng hôm nay (YYYY-MM-DD)', async () => {
    wire();
    const r = await service.getRoomAccessLog(ROOM_ID);
    expect(r.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const q = scan();
    expect(q.params[0]).toBe(r.date);
  });

  // ── ALS-002: route toàn hệ thống (roomId = null) ──────────────────────────
  describe('toàn hệ thống (roomId null)', () => {
    it('KHÔNG kiểm tồn tại phòng, KHÔNG lọc room_id (param $3 = null)', async () => {
      wire({ events: [evt()] });
      const r = await service.getRoomAccessLog(null, { date: '2026-07-28' });
      expect(r.roomId).toBeNull();
      expect(r.roomName).toBeNull();
      // Không có query kiểm phòng.
      expect(
        captured.some(
          (c) =>
            c.sql.includes('FROM rooms') && c.sql.includes('room_name FROM'),
        ),
      ).toBe(false);
      const q = scan();
      expect(q.params[1]).toBeNull();
      // Điều kiện lọc phòng phải là dạng bỏ qua được khi null.
      expect(q.sql).toContain('$2::uuid IS NULL OR COALESCE(e.room_id, dv.room_id) = $2::uuid');
    });

    it('chỉ lấy lượt nhận diện gắn với phòng (bỏ camera cổng/thang máy không thuộc phòng)', async () => {
      wire({ events: [evt()] });
      await service.getRoomAccessLog(null, { date: '2026-07-28' });
      const q = scan();
      expect(q.sql).toContain('COALESCE(e.room_id, dv.room_id) IS NOT NULL');
    });

    it('trả roomId/roomName của TỪNG event (nhiều phòng lẫn nhau)', async () => {
      wire({
        events: [
          evt({ id: 'a', room_id: 'r1', room_name: 'A101' }),
          evt({ id: 'b', room_id: 'r2', room_name: 'B202' }),
        ],
      });
      const r = await service.getRoomAccessLog(null, { date: '2026-07-28' });
      expect(r.events.map((e) => e.roomName)).toEqual(['A101', 'B202']);
    });
  });

  /** `n` lượt, mỗi lượt cách nhau 10 giây, mới nhất trước. */
  const manyEvents = (n: number, over: (i: number) => any = () => ({})) =>
    Array.from({ length: n }, (_, i) =>
      evt({
        id: `e${i + 1}`,
        event_time: new Date(Date.UTC(2026, 6, 28, 10) - i * 10_000),
        ...over(i),
      }),
    );

  // ── ALS-002: phân trang ───────────────────────────────────────────────────
  describe('phân trang', () => {
    it('mặc định page=1 limit=20; chỉ đọc tên và camera cho đúng 20 lượt của trang', async () => {
      wire({ events: manyEvents(45) });
      const r = await service.getRoomAccessLog(ROOM_ID, { date: '2026-07-28' });
      expect(detail().params[0]).toHaveLength(20);
      expect(scan().sql).not.toMatch(/JOIN (zones|departments|rooms|camera_groups)/);
      expect(r.pagination).toEqual({ page: 1, limit: 20, total: 45, totalPages: 3 });
      expect(r.events.map((e) => e.id).slice(0, 3)).toEqual(['e1', 'e2', 'e3']);
    });

    it('page=3 limit=10 → lượt 21 đến 30; totalEvents là tổng cả ngày', async () => {
      wire({ events: manyEvents(45) });
      const r = await service.getRoomAccessLog(ROOM_ID, {
        date: '2026-07-28',
        page: 3,
        limit: 10,
      });
      expect(r.pagination).toEqual({ page: 3, limit: 10, total: 45, totalPages: 5 });
      expect(r.totalEvents).toBe(45);
      expect(r.events.map((e) => e.id)).toEqual(
        Array.from({ length: 10 }, (_, i) => `e${21 + i}`),
      );
    });

    it('trang trống → không hỏi chi tiết', async () => {
      wire({ events: manyEvents(3) });
      const r = await service.getRoomAccessLog(ROOM_ID, { date: '2026-07-28', page: 9 });
      expect(r.events).toEqual([]);
      expect(detail()).toBeUndefined();
    });

    it('lật trang trong ít giây → không quét lại cả ngày', async () => {
      wire({ events: manyEvents(45) });
      await service.getRoomAccessLog(ROOM_ID, { date: '2026-07-28', page: 1 });
      await service.getRoomAccessLog(ROOM_ID, { date: '2026-07-28', page: 2 });
      await service.getRoomAccessLog(ROOM_ID, { date: '2026-07-27', page: 1 });
      expect(captured.filter((c) => isScanQuery(c.sql))).toHaveLength(2);
    });

    it('sortOrder=asc → cũ nhất trước', async () => {
      wire({ events: manyEvents(5) });
      const r = await service.getRoomAccessLog(ROOM_ID, {
        date: '2026-07-28',
        limit: 2,
        sortOrder: 'asc',
      });
      expect(r.events.map((e) => e.id)).toEqual(['e5', 'e4']);
    });
  });

  describe('lọc hướng / trạng thái và số đếm', () => {
    const mixed = () =>
      manyEvents(6, (i) => ({
        direction: i % 2 ? 'leave' : 'enter',
        ...(i < 2
          ? { match_state: 'matched' }
          : i < 5
            ? { match_state: 'unmatched_location' }
            : { match_state: 'unmatched_identity', user_id: null }),
      }));

    it('thẻ số liệu đếm cả ngày, không đổi theo bộ lọc hướng/trạng thái', async () => {
      wire({ events: mixed() });
      const r = await service.getRoomAccessLog(ROOM_ID, {
        date: '2026-07-28',
        status: ['stranger'],
        direction: 'leave',
      });
      expect(r.statusCounts).toEqual({ matched: 2, unmatched: 3, stranger: 1 });
      expect(r.totalEvents).toBe(6);
      expect(r.filteredEvents).toBe(1);
      expect(r.events.map((e) => e.id)).toEqual(['e6']);
    });

    it('số cạnh mỗi lựa chọn đếm theo các bộ lọc khác, bỏ qua chính ô đó', async () => {
      wire({ events: mixed() });
      const r = await service.getRoomAccessLog(ROOM_ID, {
        date: '2026-07-28',
        status: 'unmatched',
        direction: ['enter'],
      });
      expect(r.facets).toEqual({
        direction: { '': 3, enter: 2, leave: 1 },
        status: { '': 3, matched: 1, unmatched: 2 },
      });
    });

    it('hasSimilarity chỉ bật khi có lượt mang độ tin cậy', async () => {
      wire({ events: manyEvents(2, () => ({ similarity: null })) });
      expect((await service.getRoomAccessLog(ROOM_ID, { date: '2026-07-28' })).hasSimilarity).toBe(false);
    });
  });

  describe('grouped: nhiều người cùng lúc là một dòng', () => {
    const at = (s: number) => new Date(Date.UTC(2026, 6, 28, 10, 0, s));
    const list = () => [
      evt({ id: 'a', event_time: at(50) }),
      evt({ id: 'b', event_time: at(48) }),
      evt({ id: 'c', event_time: at(47) }),
      evt({ id: 'd', event_time: at(46) }), // cách lượt đầu nhóm 4 giây
      evt({ id: 'e', event_time: at(45), direction: 'leave' }),
      evt({ id: 'f', event_time: at(44), direction: 'leave', room_id: 'r2' }),
    ];

    it('trang tính theo nhóm và nhóm không bị cắt giữa hai trang', async () => {
      wire({ events: list() });
      const p1 = await service.getRoomAccessLog(null, { date: '2026-07-28', limit: 2, grouped: true });
      expect(p1.events.map((e) => e.id)).toEqual(['a', 'b', 'c', 'd']);
      expect(p1.pagination).toEqual({ page: 1, limit: 2, total: 4, totalPages: 2 });
      expect(p1.multiPersonGroups).toBe(1);
      const p2 = await service.getRoomAccessLog(null, { date: '2026-07-28', limit: 2, page: 2, grouped: true });
      expect(p2.events.map((e) => e.id)).toEqual(['e', 'f']);
    });
  });

  // ── ALS-002: search theo tên ──────────────────────────────────────────────
  describe('search theo users.full_name', () => {
    it('có search → truyền vào param $3, SQL dùng ILIKE', async () => {
      wire();
      await service.getRoomAccessLog(ROOM_ID, {
        date: '2026-07-28',
        search: 'Long',
      });
      const q = scan();
      expect(q.params[2]).toBe('Long');
      expect(q.sql).toContain("u.full_name ILIKE '%' || $3::text || '%'");
    });

    it('search rỗng/chỉ khoảng trắng → coi như không lọc (param null)', async () => {
      wire();
      await service.getRoomAccessLog(ROOM_ID, {
        date: '2026-07-28',
        search: '   ',
      });
      const q = scan();
      expect(q.params[2]).toBeNull();
    });
  });

  // ── meetingId: lọc theo ca họp cụ thể (AND với date, không thay biên ngày) ─
  describe('meetingId', () => {
    const MEETING_ID = '11111111-1111-4111-8111-111111111111';

    it('truyền meetingId đúng → SQL nhận param $4 + clause AND với date, không OR', async () => {
      wire({ events: [evt({ meeting_id: MEETING_ID })] });
      const r = await service.getRoomAccessLog(ROOM_ID, {
        date: '2026-07-28',
        meetingId: MEETING_ID,
      });
      const q = scan();
      expect(q.sql).toContain(
        'AND ($4::uuid IS NULL OR e.meeting_id = $4::uuid)',
      );
      expect(q.params[3]).toBe(MEETING_ID);
      expect(r.events[0].meetingId).toBe(MEETING_ID);
    });

    it('meetingId không tồn tại → mảng rỗng, không lỗi (mock giả lập COUNT/SELECT rỗng)', async () => {
      wire({ events: [] });
      const r = await service.getRoomAccessLog(ROOM_ID, {
        date: '2026-07-28',
        meetingId: MEETING_ID,
      });
      expect(r.events).toEqual([]);
      expect(r.totalEvents).toBe(0);
    });

    it('không truyền meetingId → param $4 = null, giữ hành vi cũ (mọi event trong ngày)', async () => {
      wire({ events: [evt()] });
      const r = await service.getRoomAccessLog(ROOM_ID, { date: '2026-07-28' });
      const q = scan();
      expect(q.params[3]).toBeNull();
      expect(r.events).toHaveLength(1);
    });
  });

  // ── Timezone của mặc định "hôm nay" (EC2 chạy UTC) ────────────────────────
  describe('todayStr() theo giờ VN', () => {
    afterEach(() => jest.useRealTimers());

    it('02:00 giờ VN (=19:00 UTC hôm trước) → trả NGÀY HÔM NAY theo VN, KHÔNG phải hôm qua', async () => {
      // 2026-07-28 19:00 UTC === 2026-07-29 02:00 giờ VN.
      jest.useFakeTimers().setSystemTime(new Date('2026-07-28T19:00:00Z'));
      wire();
      const r = await service.getRoomAccessLog(ROOM_ID);
      expect(r.date).toBe('2026-07-29'); // bản cũ (theo UTC) sẽ trả '2026-07-28'
    });

    it('23:00 giờ VN (=16:00 UTC cùng ngày) → vẫn đúng ngày VN', async () => {
      // 2026-07-29 16:00 UTC === 2026-07-29 23:00 giờ VN.
      jest.useFakeTimers().setSystemTime(new Date('2026-07-29T16:00:00Z'));
      wire();
      const r = await service.getRoomAccessLog(ROOM_ID);
      expect(r.date).toBe('2026-07-29');
    });

    it('chặn hồi quy: KHÔNG dùng getFullYear/getMonth/getDate theo giờ process', () => {
      // Đọc thẳng source: 3 hàm này lấy theo timezone TIẾN TRÌNH → sai trên EC2 UTC.
      const src = readFileSync(
        join(__dirname, 'ivss-room-access-log.service.ts'),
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
    const r = await service.getRoomAccessLog(ROOM_ID, { date: '2026-01-01' });
    expect(r.events).toEqual([]);
    expect(r.totalEvents).toBe(0);
    expect(r.matchedCount).toBe(0);
    expect(r.unmatchedCount).toBe(0);
  });
});
