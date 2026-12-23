import { QueryRunner } from 'typeorm';
import { CreateAttendanceKiosks20261223000004 } from '../../database/migrations/20261223000004-CreateAttendanceKiosks.js';

const run = async (direction: 'up' | 'down') => {
  const query = jest.fn<Promise<unknown[]>, [string, unknown[]?]>(() =>
    Promise.resolve([]),
  );
  await new CreateAttendanceKiosks20261223000004()[direction]({
    query,
  } as unknown as QueryRunner);
  return query.mock.calls.map(([sql, params]) => ({
    sql: sql.replace(/\s+/g, ' ').trim(),
    params,
  }));
};

describe('CreateAttendanceKiosks migration', () => {
  it('up: tạo bảng máy trước bảng lượt quét', async () => {
    const tables = (await run('up'))
      .map((c) => /^CREATE TABLE (\w+)/.exec(c.sql)?.[1])
      .filter(Boolean);
    expect(tables).toEqual(['attendance_kiosks', 'attendance_kiosk_scans']);
  });

  it('up: index riêng cho sự kiện của máy để trang live đọc nhanh', async () => {
    const sql = (await run('up')).map((c) => c.sql);
    expect(sql).toContain(
      `CREATE INDEX idx_attendance_events_kiosk ON attendance_events (meeting_id, user_id, event_time DESC) WHERE source_type = 'kiosk'`,
    );
  });

  it('up: chỉ cấp attendance.kiosk.manage cho BUSINESS_ADMIN', async () => {
    const grants = (await run('up')).filter((c) =>
      c.sql.startsWith('INSERT INTO role_permissions'),
    );
    expect(grants.map((g) => g.params)).toEqual([
      ['attendance.kiosk.manage', 'BUSINESS_ADMIN'],
    ]);
  });

  it('down: gỡ quyền rồi xóa bảng con trước bảng cha', async () => {
    const calls = (await run('down')).map((c) => c.sql);
    expect(calls[0]).toMatch(/^DELETE FROM role_permissions/);
    expect(calls[1]).toMatch(/^DELETE FROM permissions/);
    expect(calls.slice(2)).toEqual([
      'DROP INDEX IF EXISTS idx_attendance_events_kiosk',
      'DROP TABLE IF EXISTS attendance_kiosk_scans',
      'DROP TABLE IF EXISTS attendance_kiosks',
    ]);
  });
});
