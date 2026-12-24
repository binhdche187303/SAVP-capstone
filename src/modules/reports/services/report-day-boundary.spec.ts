import { MeetingActivityReportDataService } from './meeting-activity-report-data.service.js';
import { RoomUtilizationReportDataService } from './room-utilization-report-data.service.js';

// Biên ngày của báo cáo phải theo giờ Việt Nam, không phụ thuộc múi giờ của phiên CSDL:
// để trần `$1::date` thì khi CSDL chạy UTC, cuộc họp trước 07:00 rơi sang ngày hôm trước.
const params = { from: '2026-12-01', to: '2026-12-24', scope: {} } as any;

function setup<T>(Service: new (...args: any[]) => T) {
  const sqls: string[] = [];
  const dataSource = {
    query: jest.fn((sql: string) => {
      sqls.push(sql);
      return Promise.resolve([
        { count: '1', hours: '1', exists: true, total: '1' },
      ]);
    }),
  };
  const config = { get: (_key: string, fallback?: unknown) => fallback };
  return { service: new Service(dataSource, config), sqls };
}

/** Mọi so sánh với tham số ngày: `>= $1::date`, `< ($2::date + interval '1 day')`… */
const boundaries = (sqls: string[]) =>
  sqls.flatMap(
    (sql) => sql.match(/(?:>=|<=|<|>)\s*\(*\$\d::date[^\n]*/g) ?? [],
  );

describe('Biên ngày của báo cáo theo giờ Việt Nam', () => {
  it('báo cáo hoạt động cuộc họp', async () => {
    const { service, sqls } = setup(MeetingActivityReportDataService);
    await service.getCoreKpis(params);
    await service.getStatusBreakdown(params);
    await service.getMeetingDetailList(params);

    const found = boundaries(sqls);
    expect(found.length).toBeGreaterThanOrEqual(20);
    expect(found.filter((b) => !b.includes('Asia/Ho_Chi_Minh'))).toEqual([]);
  });

  it('báo cáo sử dụng phòng', async () => {
    const { service, sqls } = setup(RoomUtilizationReportDataService);
    await service.hasAnyBookingInScope(params);
    await service.getUtilizationSection(params);
    await service.getNoShowSection(params);
    await service.getActualUsageByRoom(params);
    await service.getReleasedRooms(params);
    await service.getCsvRows(params);

    const found = boundaries(sqls);
    expect(found.length).toBeGreaterThanOrEqual(16);
    expect(found.filter((b) => !b.includes('Asia/Ho_Chi_Minh'))).toEqual([]);
  });
});
