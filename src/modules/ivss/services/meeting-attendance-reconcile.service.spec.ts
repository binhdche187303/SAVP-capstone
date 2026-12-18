import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { MeetingAttendanceReconcileService } from './meeting-attendance-reconcile.service';

const ROOM_A102 = '87e2a6c8-edf7-4315-97bf-02516a51395d';
const ROOM_A114 = 'f9b2f435-6cea-4aa5-a6e3-898d10b58d40';

describe('MeetingAttendanceReconcileService', () => {
  let calls: Array<{ sql: string; params: unknown[] }>;
  let sightings: Array<Record<string, unknown>>;
  let existing: Array<{ id: string }>;
  let meetings: Array<Record<string, unknown>>;
  let servedRows: Array<Record<string, unknown>>;
  let service: MeetingAttendanceReconcileService;

  const start = new Date('2026-12-18T08:30:00.000Z'); // 15:30 VN
  const end = new Date('2026-12-18T08:45:00.000Z');

  beforeEach(() => {
    calls = [];
    sightings = [];
    existing = [];
    servedRows = [];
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
      if (sql.includes('FROM meeting_participants mp'))
        return Promise.resolve(sightings);
      if (sql.startsWith('SELECT id FROM attendance_records'))
        return Promise.resolve(existing);
      if (sql.includes('INSERT INTO attendance_records'))
        return Promise.resolve([{ id: 'rec-1' }]);
      return Promise.resolve([]);
    });
    const dataSource = { manager: { query } } as unknown as DataSource;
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
      c.sql.includes('FROM meeting_participants mp'),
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
      calls.some((c) => c.sql.includes('FROM meeting_participants mp')),
    ).toBe(false);
  });

  it('lượt thấy trong cửa sổ vào sớm nhưng đang có cuộc họp khác cùng phòng → không tính cho cuộc họp sau', async () => {
    await service.reconcile();
    const q = calls.find((c) =>
      c.sql.includes('FROM meeting_participants mp'),
    )!;
    expect(q.sql).toMatch(/NOT EXISTS/);
    expect(q.sql).toMatch(/o\.room_id/);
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
      c.sql.includes('FROM meeting_participants mp'),
    )!;
    expect((q.params.find(Array.isArray) as string[]).sort()).toEqual([
      '21',
      '40',
    ]);
  });
});
