import { VisitorReportProvider } from './visitor.provider.js';

const KPIS = { totalVisits: 9, uniqueVisitors: 7, avgStayMinutes: 40, overstayCount: 1, noShowRate: 25 };

const run = async (
  scope: { unrestricted: boolean; departmentIds: string[] | null },
  filters: Record<string, unknown> = {},
) => {
  const visits = {
    computeKpis: jest.fn().mockResolvedValue(KPIS),
    stats: jest.fn().mockResolvedValue({
      byPeriod: [{ bucket: '2026-12-24', count: 9 }],
      byDepartment: [{ name: 'Khoa A', count: 9 }],
    }),
    reportRows: jest.fn().mockResolvedValue({ rows: [{ code: 'K1' }], total: 12 }),
  };
  const provider = new VisitorReportProvider({ query: jest.fn().mockResolvedValue([]) } as never, visits as never);
  const model = await provider.build(
    { from: '2026-12-18', to: '2026-12-24', ...filters } as never,
    scope,
    { page: 1, limit: 20 } as never,
    new Date('2026-12-24T14:00:00Z'),
  );
  return { visits, model, kpi: Object.fromEntries(model.kpis.map((k) => [k.key, k.value])) };
};

describe('VisitorReportProvider — phạm vi đơn vị', () => {
  it('quản lý nhiều đơn vị: hỏi một lần cho tất cả, giữ đúng khách duy nhất và tỷ lệ không đến', async () => {
    const { visits, kpi, model } = await run({ unrestricted: false, departmentIds: ['d1', 'd2', 'd3'] });
    for (const f of [visits.computeKpis, visits.stats, visits.reportRows]) {
      expect(f).toHaveBeenCalledTimes(1);
      expect(f.mock.calls[0][0].departmentId).toEqual(['d1', 'd2', 'd3']);
    }
    expect(kpi).toEqual(KPIS);
    expect(model.total).toBe(12);
  });

  it('không quản lý đơn vị nào: lọc theo một đơn vị không tồn tại, không bao giờ thành "không lọc"', async () => {
    const { visits } = await run({ unrestricted: false, departmentIds: [] });
    for (const f of [visits.computeKpis, visits.stats, visits.reportRows]) {
      expect(f.mock.calls[0][0].departmentId).toEqual(['00000000-0000-0000-0000-000000000000']);
    }
  });

  it('quản trị: theo đúng đơn vị đã chọn, không chọn thì lấy hết', async () => {
    const chosen = await run({ unrestricted: true, departmentIds: null }, { departmentId: 'd9' });
    expect(chosen.visits.computeKpis.mock.calls[0][0].departmentId).toBe('d9');
    const all = await run({ unrestricted: true, departmentIds: null });
    expect(all.visits.computeKpis.mock.calls[0][0].departmentId).toBeUndefined();
  });
});
