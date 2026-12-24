import { Inject, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { VISITOR_REPORT_SOURCE, type VisitorReportSource } from '../../../../common/ports/visitor-report-source.js';
import { REPORT_DEFINITIONS } from '../report-definition.registry.js';
import { describeFilters } from '../report-filter-lines.js';
import type { ReportFilters, ReportModel, ReportPage, ReportProvider, ResolvedScope } from '../report-model.js';

/** Không khớp đơn vị nào. */
const NO_DEPARTMENT = '00000000-0000-0000-0000-000000000000';

/**
 * Khách đến làm việc (2.13). KPI và biểu đồ đi qua đúng `VisitQueryService` của `GET /visitors/stats` (qua port VISITOR_REPORT_SOURCE)
 * để hai nơi luôn khớp; bảng không chứa số giấy tờ và điện thoại.
 */
@Injectable()
export class VisitorReportProvider implements ReportProvider {
  readonly type = 'visitor' as const;

  constructor(
    private readonly dataSource: DataSource,
    @Inject(VISITOR_REPORT_SOURCE) private readonly visits: VisitorReportSource,
  ) {}

  async build(filters: ReportFilters, scope: ResolvedScope, page: ReportPage | null, now: Date): Promise<ReportModel> {
    const def = REPORT_DEFINITIONS.visitor;
    // Phạm vi MANAGER: chỉ khách của các đơn vị mình tiếp (ReportScopeService đã kiểm và gộp đơn vị con).
    // Không quản lý đơn vị nào thì phải ra rỗng: bộ lọc đơn vị trống nghĩa là "không lọc".
    const departmentId = scope.unrestricted
      ? filters['departmentId'] || undefined
      : scope.departmentIds?.length ? scope.departmentIds : [NO_DEPARTMENT];
    const base = { from: filters.from, to: filters.to, departmentId, purpose: filters['purpose'] };
    const [kpis, stats, list] = await Promise.all([
      this.visits.computeKpis(base, now),
      this.visits.stats(base),
      this.visits.reportRows({ ...base, status: filters['status'], q: filters.q }, page, now),
    ]);

    return {
      type: 'visitor',
      title: def.title,
      period: { from: filters.from, to: filters.to },
      filterLines: await describeFilters(this.dataSource, def, filters),
      kpis: [
        { key: 'totalVisits', label: 'Tổng lượt', value: kpis.totalVisits, format: 'number' },
        { key: 'uniqueVisitors', label: 'Khách duy nhất', value: kpis.uniqueVisitors, format: 'number' },
        { key: 'avgStayMinutes', label: 'Lưu trú TB', value: kpis.avgStayMinutes, format: 'minutes' },
        { key: 'overstayCount', label: 'Lượt quá giờ', value: kpis.overstayCount, format: 'number' },
        { key: 'noShowRate', label: 'Tỷ lệ không đến', value: kpis.noShowRate, format: 'percent' },
      ],
      charts: [
        { key: 'daily', data: stats.byPeriod.map((b) => ({ date: b.bucket, count: b.count })) },
        { key: 'byDepartment', data: stats.byDepartment.map((d) => ({ name: d.name, count: d.count })) },
      ],
      columns: def.columns,
      rows: list.rows,
      total: list.total,
    };
  }
}
