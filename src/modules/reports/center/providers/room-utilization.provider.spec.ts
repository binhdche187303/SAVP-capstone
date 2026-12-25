import { hoursWithinSql, MEETING_PRESENCE_LATERAL } from '../../../analytics/repositories/room-analytics-scope.js';
import { RoomUtilizationReportProvider } from './room-utilization.provider.js';

const run = async (scope: { unrestricted: boolean; departmentIds: string[] | null }, filters: Record<string, unknown> = {}) => {
  const query = jest.fn().mockResolvedValue([]);
  const provider = new RoomUtilizationReportProvider({ query } as never);
  await provider.build({ from: '2026-11-01', to: '2026-11-20', ...filters } as never, scope, null, new Date('2026-11-20T05:00:00Z'));
  const [sql, params] = query.mock.calls[0] as [string, unknown[]];
  return { sql, params };
};

describe('RoomUtilizationReportProvider — phạm vi dữ liệu', () => {
  it('quản trị / BGH (unrestricted): không lọc theo người đặt', async () => {
    const { sql, params } = await run({ unrestricted: true, departmentIds: null });
    expect(sql).not.toMatch(/booked_by/);
    expect(params).toEqual(['2026-11-01', '2026-11-20']);
  });

  it('MANAGER: chỉ tính lượt đặt do cán bộ thuộc đơn vị mình quản lý tạo', async () => {
    const { sql, params } = await run({ unrestricted: false, departmentIds: ['d1', 'd2'] });
    expect(sql).toMatch(/bu\.id = rb\.booked_by AND bu\.department_id = ANY\(\$3::uuid\[\]\)/);
    expect(sql).toMatch(/m\.calendar_department_id = ANY\(\$3::uuid\[\]\)/);
    expect(params).toEqual(['2026-11-01', '2026-11-20', ['d1', 'd2']]);
  });

  it('MANAGER + bộ lọc phòng: tham số phạm vi đứng sau tham số bộ lọc', async () => {
    const { sql, params } = await run({ unrestricted: false, departmentIds: ['d1'] }, { roomId: 'r1' });
    expect(sql).toMatch(/r\.id = ANY\(\$3::uuid\[\]\)/);
    expect(sql).toMatch(/bu\.department_id = ANY\(\$4::uuid\[\]\)/);
    expect(params[3]).toEqual(['d1']);
  });

  it('MANAGER không quản lý đơn vị nào: danh sách rỗng → không lộ dữ liệu', async () => {
    const { params } = await run({ unrestricted: false, departmentIds: null });
    expect(params[2]).toEqual([]);
  });
});

describe('RoomUtilizationReportProvider — cuộc họp không có lượt đặt phòng', () => {
  it('tính cả meetings.room_id (lịch VPĐT), bỏ cuộc họp đã có room_bookings để không đếm trùng', async () => {
    const { sql } = await run({ unrestricted: true, departmentIds: null });
    expect(sql).toMatch(/FROM meetings m/);
    expect(sql).toMatch(/NOT EXISTS \(SELECT 1 FROM room_bookings x WHERE x\.meeting_id = m\.id\)/);
    expect(sql).toMatch(/m\.status IN \('scheduled','in_progress','completed'\)/);
  });

  it('giờ thực dùng lấy theo khoảng có người điểm danh dùng chung với thống kê phòng, chưa ai tới thì là 0', async () => {
    const { sql } = await run({ unrestricted: true, departmentIds: null });
    expect(sql).toContain(`LEFT JOIN ${MEETING_PRESENCE_LATERAL} seen ON true`);
    expect(sql).not.toContain('LEAST(MAX(COALESCE(');
  });

  it('đến sớm, về muộn không làm phòng vượt 100%: chỉ tính phần nằm trong khung đã đặt', async () => {
    const { sql } = await run({ unrestricted: true, departmentIds: null });
    expect(sql).toContain(hoursWithinSql('seen.first_at', 'seen.last_at', 'm.start_time', 'm.end_time'));
    expect(sql).toContain(hoursWithinSql('rbu.first_presence_at', 'rbu.last_presence_at', 'rb.reserved_start_time', 'rb.reserved_end_time'));
    expect(sql).not.toContain('(seen.last_at - seen.first_at)');
  });

  it('chỉ tính giờ dùng của cuộc họp đã kết thúc, giống trang hiệu suất phòng', async () => {
    const { sql } = await run({ unrestricted: true, departmentIds: null });
    expect(sql).toMatch(/WHEN m\.status <> 'completed' THEN 0/);
  });
});
