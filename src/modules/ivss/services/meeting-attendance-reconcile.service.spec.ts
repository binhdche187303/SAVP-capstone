import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { MeetingAttendanceReconcileService } from './meeting-attendance-reconcile.service';

const ROOM_A102 = '87e2a6c8-edf7-4315-97bf-02516a51395d';
const ROOM_A114 = 'f9b2f435-6cea-4aa5-a6e3-898d10b58d40';

describe('MeetingAttendanceReconcileService', () => {
  let calls: Array<{ sql: string; params: unknown[] }>;
  let sightings: Array<Record<string, unknown>>;
  let existing: Array<Record<string, unknown>>;
  let meetings: Array<Record<string, unknown>>;
  let servedRows: Array<Record<string, unknown>>;
  let insertRows: Array<{ id: string }>;
  let service: MeetingAttendanceReconcileService;

  const start = new Date('2026-12-18T08:30:00.000Z'); // 15:30 VN
  const end = new Date('2026-12-18T08:45:00.000Z');

  beforeEach(() => {
    calls = [];
    sightings = [];
    existing = [];
    servedRows = [];
    insertRows = [{ id: 'rec-1' }];
    meetings = [
      {
        id: 'm-a102',
        room_id: ROOM_A102,
        start_time: start,
        effective_end: end,
      },
    ];
    const query = jest.fn((sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      if (sql.includes("config_key = 'ivss.channel_room_map'"))
        return Promise.resolve([
          { config_json: { '21': ROOM_A102, '40': ROOM_A114 } },
        ]);
      if (sql.includes('served_room_ids')) return Promise.resolve(servedRows);
      if (sql.includes('attendance.early_checkin_minutes'))
        return Promise.resolve([{ config_value: '15' }]);
      if (sql.includes('attendance.late_grace_minutes'))
        return Promise.resolve([{ config_value: '5' }]);
      if (sql.includes('FROM meetings m')) return Promise.resolve(meetings);
      if (sql.includes('JOIN iot_device_events e'))
        return Promise.resolve(sightings);
      if (sql.startsWith('SELECT id, check_in_method'))
        return Promise.resolve(existing);
      if (sql.includes('INSERT INTO attendance_records'))
        return Promise.resolve(insertRows);
      return Promise.resolve([]);
    });
    const dataSource = {
      manager: { query },
      transaction: (cb: (m: { query: typeof query }) => unknown) =>
        cb({ query }),
    } as unknown as DataSource;
    const config = {
      get: jest.fn((_k: string, def?: unknown) => def),
    } as unknown as ConfigService;
    service = new MeetingAttendanceReconcileService(dataSource, config);
  });

  const inserted = () =>
    calls.filter((c) => c.sql.includes('INSERT INTO attendance_records'));

  it('người được mời đi qua camera phòng trước giờ họp → Có mặt', async () => {
    sightings = [
      {
        user_id: 'u1',
        first_at: new Date('2026-12-18T08:27:00Z'),
        last_at: new Date('2026-12-18T08:34:00Z'),
        device_id: 'bridge',
      },
    ];
    const r = await service.reconcile();
    expect(r).toEqual({ meetings: 1, created: 1 });
    const ins = inserted()[0];
    // is_late=false, late_minutes=0, status=present
    expect(ins.params.slice(3, 6)).toEqual([false, 0, 'present']);
    // kênh của đúng phòng họp
    const q = calls.find((c) =>
      c.sql.includes('JOIN iot_device_events e'),
    )!;
    expect(q.params).toContainEqual(['21']);
  });

  it('thấy sau giờ bắt đầu + ân hạn → Đi trễ, số phút trễ tính từ giờ bắt đầu', async () => {
    sightings = [
      {
        user_id: 'u2',
        first_at: new Date('2026-12-18T08:39:00Z'),
        last_at: new Date('2026-12-18T08:39:00Z'),
        device_id: 'bridge',
      },
    ];
    await service.reconcile();
    expect(inserted()[0].params.slice(3, 6)).toEqual([true, 9, 'late']);
  });

  it('đã có bản ghi điểm danh (camera trực tiếp / sửa tay) → KHÔNG tạo mới, không đổi trạng thái', async () => {
    existing = [{ id: 'rec-old' }];
    sightings = [
      {
        user_id: 'u1',
        first_at: new Date('2026-12-18T08:31:00Z'),
        last_at: new Date('2026-12-18T08:31:00Z'),
        device_id: 'bridge',
      },
    ];
    const r = await service.reconcile();
    expect(r.created).toBe(0);
    expect(inserted()).toHaveLength(0);
    const upd = calls.find((c) => c.sql.includes('UPDATE attendance_records'))!;
    expect(upd.sql).not.toMatch(/attendance_status|is_late/);
  });

  describe('bản ghi do máy điểm danh tạo, camera định danh muộn', () => {
    const seenAt = (hhmm: string) => {
      const at = new Date(`2026-12-18T${hhmm}:00Z`);
      sightings = [
        { user_id: 'u1', first_at: at, last_at: at, device_id: 'bridge' },
      ];
    };
    const kioskRecord = (over: Record<string, unknown> = {}) => {
      existing = [
        {
          id: 'rec-9',
          check_in_method: 'kiosk',
          check_in_time: new Date('2026-12-18T08:41:00Z'),
          attendance_status: 'late',
          verified_by: null,
          ...over,
        },
      ];
    };
    const moved = () =>
      calls.filter(
        (c) =>
          c.sql.includes('UPDATE attendance_records') &&
          c.sql.includes('check_in_time ='),
      );

    it('camera thấy trước giờ họp → dời giờ vào, hết trễ', async () => {
      seenAt('08:27');
      kioskRecord();
      await service.reconcile();
      expect(moved().map((c) => c.params)).toEqual([
        ['rec-9', new Date('2026-12-18T08:27:00Z'), false, 0, 'present'],
      ]);
    });

    it('camera thấy sớm hơn nhưng vẫn quá ân hạn → trễ ít hơn', async () => {
      seenAt('08:38');
      kioskRecord();
      await service.reconcile();
      expect(moved()[0].params).toEqual([
        'rec-9',
        new Date('2026-12-18T08:38:00Z'),
        true,
        8,
        'late',
      ]);
    });

    it.each([
      ['camera thấy muộn hơn máy', '08:43', {}],
      ['đã sửa tay', '08:27', { verified_by: 'u9' }],
      ['bản ghi của camera', '08:27', { check_in_method: 'door_camera' }],
      ['đã về sớm', '08:27', { attendance_status: 'left_early' }],
    ])('%s → giữ nguyên giờ vào', async (_ten, time, over) => {
      seenAt(time);
      kioskRecord(over);
      await service.reconcile();
      expect(moved()).toEqual([]);
    });
  });

  describe('gắn lại lượt camera vào đúng cuộc họp', () => {
    const relinks = () =>
      calls.filter((c) => c.sql.includes('UPDATE iot_device_events'));
    const seen = (unlinked: string[] | null) => {
      sightings = [
        {
          user_id: 'u1',
          first_at: new Date('2026-12-18T08:27:00Z'),
          last_at: new Date('2026-12-18T08:34:00Z'),
          device_id: 'bridge',
          unlinked_ids: unlinked,
        },
      ];
    };

    it('lượt đang gắn cuộc họp khác hoặc chưa gắn → chuyển về cuộc họp của người đó', async () => {
      seen(['ev-1', 'ev-2']);
      await service.reconcile();
      expect(relinks()).toHaveLength(1);
      expect(relinks()[0].params).toEqual([
        ['ev-1', 'ev-2'],
        'm-a102',
        ROOM_A102,
      ]);
      expect(relinks()[0].sql).toContain("'matchState', 'matched'");
    });

    it('đã có bản ghi điểm danh → vẫn gắn lại lượt camera', async () => {
      existing = [{ id: 'rec-old' }];
      seen(['ev-1']);
      await service.reconcile();
      expect(relinks()).toHaveLength(1);
    });

    it('mọi lượt đã gắn đúng → không ghi gì', async () => {
      seen(null);
      await service.reconcile();
      expect(relinks()).toHaveLength(0);
    });

    it('không lấy lượt đã được tính cho một cuộc họp khác của chính người đó', async () => {
      await service.reconcile();
      const q = calls.find((c) =>
        c.sql.includes('JOIN iot_device_events e'),
      )!;
      expect(q.sql).toMatch(
        /FILTER \(\s*WHERE e\.meeting_id IS NULL\s+OR e\.payload_json->>'matchState' IS DISTINCT FROM 'matched'\s*\)/,
      );
    });
  });

  it('máy điểm danh vừa ghi trước → không đếm, không thêm sự kiện', async () => {
    sightings = [
      { user_id: 'u1', first_at: start, last_at: start, device_id: 'bridge' },
    ];
    insertRows = [];
    expect((await service.reconcile()).created).toBe(0);
    expect(
      calls.some((c) => c.sql.includes('INSERT INTO attendance_events')),
    ).toBe(false);
    expect(calls.some((c) => c.sql.includes('pg_advisory_xact_lock'))).toBe(
      true,
    );
  });

  it('phòng không có camera nào gắn → bỏ qua, không truy vấn hành trình', async () => {
    meetings = [
      {
        id: 'm-x',
        room_id: '00000000-0000-0000-0000-000000000000',
        start_time: start,
        effective_end: end,
      },
    ];
    const r = await service.reconcile();
    expect(r).toEqual({ meetings: 0, created: 0 });
    expect(
      calls.some((c) => c.sql.includes('JOIN iot_device_events e')),
    ).toBe(false);
  });

  it('lượt thấy trong cửa sổ vào sớm nhưng đang có cuộc họp khác cùng phòng → không tính cho cuộc họp sau', async () => {
    await service.reconcile();
    const q = calls.find((c) =>
      c.sql.includes('JOIN iot_device_events e'),
    )!;
    expect(q.sql).toMatch(/NOT EXISTS/);
    expect(q.sql).toMatch(/o\.room_id/);
  });

  it('cuộc họp đang diễn ra không mời người đó → lượt đến sớm vẫn tính cho cuộc họp sau', async () => {
    await service.reconcile();
    const sql = calls.find((c) => c.sql.includes('JOIN iot_device_events e'))!.sql;
    const other = sql.slice(sql.indexOf('SELECT 1 FROM meetings o'));
    expect(other).toContain('op.meeting_id = o.id AND op.user_id = mp.user_id');
  });

  it('cuộc họp cũ hơn khoảng nhìn lại nhưng vừa được nhập, đổi giờ hoặc thêm người → vẫn đối soát', async () => {
    await service.reconcile(48);

    const { sql, params } = calls.find((c) => c.sql.includes('FROM meetings m'))!;
    const flat = sql.replace(/\s+/g, ' ');
    expect(params).toEqual([15, 48]);
    expect(flat).toContain(
      "OR m.id IN (SELECT mp.meeting_id FROM meeting_participants mp WHERE mp.created_at >= now() - ($2 * interval '1 hour'))",
    );
    expect(flat).toContain(
      "OR m.id IN (SELECT me.meeting_id FROM meeting_events me WHERE me.event_type = 'vpdt_schedule_changed' AND me.event_time >= now() - ($2 * interval '1 hour'))",
    );
  });

  it('camera phục vụ thêm phòng phụ (served_room_ids) → kênh của camera đó cũng tính cho phòng phụ', async () => {
    servedRows = [{ room_id: ROOM_A102, served_room_ids: [ROOM_A114] }];
    meetings = [
      {
        id: 'm-a114',
        room_id: ROOM_A114,
        start_time: start,
        effective_end: end,
      },
    ];
    await service.reconcile();
    const q = calls.find((c) =>
      c.sql.includes('JOIN iot_device_events e'),
    )!;
    expect((q.params.find(Array.isArray) as string[]).sort()).toEqual([
      '21',
      '40',
    ]);
  });
});
