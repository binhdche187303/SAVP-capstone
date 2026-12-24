import { EFFECTIVE_ROOM_BOOKINGS_CTE } from '../../analytics/repositories/room-analytics-scope.js';
import { MeetingActivityReportDataService } from './meeting-activity-report-data.service.js';
import { RoomUtilizationReportDataService } from './room-utilization-report-data.service.js';

// Cuộc họp đồng bộ từ VPĐT gán phòng ngay trên cuộc họp và KHÔNG có dòng room_bookings.
// Chỉ đọc room_bookings thì tên phòng trống, hiệu suất phòng 0%, file CSV không có dòng nào.
const params = { from: '2026-12-01', to: '2026-12-24', scope: {} } as any;

function setup<T>(Service: new (...args: any[]) => T) {
  const sqls: string[] = [];
  const dataSource = {
    query: jest.fn((sql: string) => {
      sqls.push(sql);
      return Promise.resolve([
        { count: '4', hours: '6', exists: true, total: '4' },
      ]);
    }),
  };
  const config = { get: (_key: string, fallback?: unknown) => fallback };
  return { service: new Service(dataSource, config), sqls };
}

describe('Báo cáo tính cả cuộc họp đồng bộ từ VPĐT', () => {
  it('hoạt động cuộc họp: hiệu suất phòng và tên phòng', async () => {
    const { service, sqls } = setup(MeetingActivityReportDataService);
    await service.getCoreKpis(params);
    await service.getMeetingDetailList(params);

    const booked = sqls.find((sql) => sql.includes('AS hours'));
    expect(booked).toContain(EFFECTIVE_ROOM_BOOKINGS_CTE);
    expect(booked).toContain('FROM effective_room_bookings rb');
    expect(sqls.at(-1)).toContain('r.id = COALESCE(rb.room_id, m.room_id)');
  });

  it('hoạt động cuộc họp: không đếm cuộc họp đã xoá', async () => {
    const { service, sqls } = setup(MeetingActivityReportDataService);
    await service.getCoreKpis(params);
    await service.getStatusBreakdown(params);
    await service.getMeetingDetailList(params);

    const meetingSqls = sqls.filter((sql) => /\bmeetings m\b/.test(sql));
    expect(meetingSqls).toHaveLength(11);
    expect(
      meetingSqls.filter((sql) => !sql.includes('m.deleted_at IS NULL')),
    ).toEqual([]);
  });

  it('sử dụng phòng (file CSV): có dữ liệu, giờ đặt và từng lượt họp', async () => {
    const { service, sqls } = setup(RoomUtilizationReportDataService);
    await service.hasAnyBookingInScope(params);
    await service.getUtilizationSection(params);
    await service.getActualUsageByRoom(params);
    await service.getCsvRows(params);

    // Riêng giờ dùng thật tính từ room_booking_usages, luôn gắn với một lượt đặt.
    const perRoom = sqls.filter(
      (sql) =>
        /room_bookings rb/.test(sql) && !/FROM room_booking_usages/.test(sql),
    );
    expect(perRoom).toHaveLength(4);
    for (const sql of perRoom) {
      expect(sql).toContain(EFFECTIVE_ROOM_BOOKINGS_CTE);
      expect(sql).toContain('FROM effective_room_bookings rb');
    }
  });
});
