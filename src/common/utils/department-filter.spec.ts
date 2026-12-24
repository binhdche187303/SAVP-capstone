import { GateAccessHistoryService } from '../../modules/gate-access/services/gate-access-history.service';
import { GateAccessReportDataService } from '../../modules/reports/services/gate-access-report-data.service';
import { MeetingActivityReportDataService } from '../../modules/reports/services/meeting-activity-report-data.service';
import { VisitQueryService } from '../../modules/visitors/services/visit-query.service';
import { departmentSubtreeOfParam } from './department-tree.util';

// Chọn một đơn vị là chọn cả các đơn vị con (Khoa gồm các bộ môn), ở mọi màn hình và báo cáo.
const FACULTY = '11111111-1111-4111-8111-111111111111';
const period = { from: '2026-12-01', to: '2026-12-24' };

/** Dịch vụ thật chạy trên cơ sở dữ liệu giả; trả về các câu lệnh có tham số là đơn vị đã chọn. */
async function filteredBy<T>(
  Service: new (...args: any[]) => T,
  use: (service: T) => Promise<unknown>,
): Promise<string[]> {
  const sqls: string[] = [];
  const query = jest.fn((sql: string, params: unknown[] = []) => {
    if (params.flat().includes(FACULTY)) sqls.push(sql.replace(/\s+/g, ' '));
    return Promise.resolve([{ count: '0', total: '0', hours: '0' }]);
  });
  const db = { query, manager: { query } };
  await use(new Service(db, { get: (_k: string, d: unknown) => d }));
  return sqls;
}

describe('lọc theo đơn vị gồm cả đơn vị con', () => {
  const subtree = (n: number) => departmentSubtreeOfParam(`$${n}`).replace(/\s+/g, ' ');

  it('khách: danh sách và thống kê', async () => {
    const sqls = await filteredBy(VisitQueryService as any, (s: any) =>
      s.computeKpis({ ...period, departmentId: FACULTY }),
    );
    expect(sqls).toHaveLength(1);
    expect(sqls[0]).toContain(`v.department_id IN (${subtree(3)})`);
  });

  it('lịch sử ra vào cổng', async () => {
    const sqls = await filteredBy(GateAccessHistoryService as any, (s: any) =>
      s.listAll({ departmentId: FACULTY, page: 1, limit: 20 }),
    );
    expect(sqls.length).toBeGreaterThan(0);
    for (const sql of sqls) expect(sql).toContain(`u.department_id IN (${subtree(1)})`);
  });

  it('báo cáo ra vào cổng', async () => {
    const sqls = await filteredBy(GateAccessReportDataService as any, (s: any) =>
      s.listSessionsForExport({ ...period, scope: { zoneId: null, departmentId: FACULTY, userId: null } }),
    );
    expect(sqls).toHaveLength(1);
    expect(sqls[0]).toContain(`u.department_id IN (${subtree(3)})`);
  });

  it('báo cáo hoạt động cuộc họp', async () => {
    const sqls = await filteredBy(MeetingActivityReportDataService as any, (s: any) =>
      s.getMeetingDetailList({ ...period, scope: { departmentId: FACULTY, roomId: null, organizerId: null } }),
    );
    expect(sqls).toHaveLength(1);
    expect(sqls[0]).toContain(`SELECT id FROM users WHERE department_id IN (${subtree(3)})`);
  });
});
