import { filterValues } from '../../../../common/utils/filter-selection.js';
import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { REPORT_DEFINITIONS } from '../report-definition.registry.js';
import { describeFilters } from '../report-filter-lines.js';
import type { ReportFilters, ReportModel, ReportPage, ReportProvider, ResolvedScope } from '../report-model.js';
import { pageRows, pct, round1, vnDayKey, vnDayLabel } from './report-provider.util.js';

const TZ = `'Asia/Ho_Chi_Minh'`;
// Cùng công thức và trạng thái với RoomUtilizationReportDataService (không sửa service đó): đặt = thời lượng đặt,
// thực dùng = actual_start..actual_end, nếu thiếu thì first_presence..last_presence.
const ACTUAL_HOURS = `CASE
    WHEN rbu.actual_start_time IS NOT NULL AND rbu.actual_end_time IS NOT NULL THEN EXTRACT(EPOCH FROM (rbu.actual_end_time - rbu.actual_start_time)) / 3600
    WHEN rbu.first_presence_at IS NOT NULL AND rbu.last_presence_at IS NOT NULL THEN EXTRACT(EPOCH FROM (rbu.last_presence_at - rbu.first_presence_at)) / 3600
    ELSE 0 END`;

interface Row { room_id: string; room_name: string; building: string | null; capacity: number; day: Date; booked: string; used: string; meetings: string; no_show: string }

/**
 * Sử dụng phòng họp (2.13): theo phòng và theo ngày VN; lọc `building` (rooms.site_name) và `roomId`.
 * Phạm vi MANAGER: phòng họp là tài nguyên dùng chung → chỉ tính lượt đặt do cán bộ thuộc đơn vị mình quản lý tạo
 * (`room_bookings.booked_by`) và cuộc họp của đơn vị (lịch đơn vị / người tổ chức thuộc đơn vị).
 * Quản trị / Ban giám hiệu (unrestricted) thấy toàn bộ.
 */
@Injectable()
export class RoomUtilizationReportProvider implements ReportProvider {
  readonly type = 'room-utilization' as const;

  constructor(private readonly dataSource: DataSource) {}

  async build(filters: ReportFilters, scope: ResolvedScope, page: ReportPage | null, _now: Date): Promise<ReportModel> {
    const def = REPORT_DEFINITIONS['room-utilization'];
    const params: unknown[] = [filters.from, filters.to];
    let roomClause = '';
    if (filters['roomId']) { params.push(filterValues(filters['roomId'])); roomClause += ` AND r.id = ANY($${params.length}::uuid[])`; }
    if (filters['building']) { params.push(filterValues(filters['building'])); roomClause += ` AND r.site_name = ANY($${params.length}::text[])`; }
    let bookingScope = '';
    let meetingScope = '';
    if (!scope.unrestricted) {
      params.push(scope.departmentIds ?? []);
      const p = `$${params.length}::uuid[]`;
      bookingScope = ` AND EXISTS (SELECT 1 FROM users bu WHERE bu.id = rb.booked_by AND bu.department_id = ANY(${p}))`;
      meetingScope = ` AND (m.calendar_department_id = ANY(${p})
                            OR EXISTS (SELECT 1 FROM users ou WHERE ou.id = m.organizer_id AND ou.department_id = ANY(${p})))`;
    }

    // Lượt dùng phòng = lượt đặt phòng (room_bookings) + cuộc họp gán phòng nhưng không có lượt đặt
    // (lịch đồng bộ từ VPĐT chỉ có meetings.room_id). Cuộc họp: đặt = start..end theo lịch;
    // thực dùng = khoảng có người điểm danh (vào sớm nhất → ra/nhận diện muộn nhất, kẹp trong lịch ±30'),
    // chưa có điểm danh thì lấy actual_start..actual_end khi đã kết thúc; không tính không-đến.
    const rows: Row[] = await this.dataSource.query(
      `WITH uses AS (
         SELECT rb.room_id, rb.reserved_start_time AS start_at, rb.id::text AS use_id,
                EXTRACT(EPOCH FROM (rb.reserved_end_time - rb.reserved_start_time)) / 3600 AS booked,
                COALESCE(${ACTUAL_HOURS}, 0) AS used,
                EXISTS (SELECT 1 FROM no_show_cases nsc WHERE nsc.booking_id = rb.id AND nsc.detection_status IN ('confirmed','released')) AS no_show
           FROM room_bookings rb
           LEFT JOIN room_booking_usages rbu ON rbu.booking_id = rb.id
          WHERE rb.status IN ('approved','active','completed','released')
            AND rb.reserved_start_time >= ($1::date)::timestamp AT TIME ZONE ${TZ}
            AND rb.reserved_start_time < (($2::date) + 1)::timestamp AT TIME ZONE ${TZ}
            ${bookingScope}
         UNION ALL
         SELECT m.room_id, m.start_time, m.id::text,
                EXTRACT(EPOCH FROM (m.end_time - m.start_time)) / 3600,
                COALESCE(
                  (SELECT EXTRACT(EPOCH FROM (
                            LEAST(MAX(COALESCE(ar.check_out_time, ar.last_detected_at, ar.check_in_time)), m.end_time + interval '30 minutes')
                          - GREATEST(MIN(COALESCE(ar.check_in_time, ar.first_detected_at)), m.start_time - interval '30 minutes'))) / 3600
                     FROM attendance_records ar
                    WHERE ar.meeting_id = m.id AND ar.attendance_status <> 'invalidated'
                      AND COALESCE(ar.check_in_time, ar.first_detected_at) IS NOT NULL),
                  CASE WHEN m.status = 'completed' AND m.actual_start_time IS NOT NULL AND m.actual_end_time IS NOT NULL
                       THEN EXTRACT(EPOCH FROM (m.actual_end_time - m.actual_start_time)) / 3600 END,
                  0),
                false
           FROM meetings m
          WHERE m.room_id IS NOT NULL AND m.deleted_at IS NULL
            AND m.status IN ('scheduled','in_progress','completed')
            AND m.end_time > m.start_time
            AND m.start_time >= ($1::date)::timestamp AT TIME ZONE ${TZ}
            AND m.start_time < (($2::date) + 1)::timestamp AT TIME ZONE ${TZ}
            AND NOT EXISTS (SELECT 1 FROM room_bookings x WHERE x.meeting_id = m.id)
            ${meetingScope}
       )
       SELECT r.id AS room_id, r.room_name, r.site_name AS building, r.capacity,
              (u.start_at AT TIME ZONE ${TZ})::date::timestamp AT TIME ZONE ${TZ} AS day,
              COALESCE(SUM(u.booked), 0)::text AS booked,
              COALESCE(SUM(GREATEST(u.used, 0)), 0)::text AS used,
              COUNT(DISTINCT u.use_id)::text AS meetings,
              COUNT(DISTINCT u.use_id) FILTER (WHERE u.no_show)::text AS no_show
         FROM uses u
         JOIN rooms r ON r.id = u.room_id AND r.deleted_at IS NULL
        WHERE true ${roomClause}
        GROUP BY r.id, r.room_name, r.site_name, r.capacity, 5`,
      params,
    );

    const byRoom = new Map<string, { roomName: string; building: string | null; capacity: number; booked: number; used: number; meetings: number; noShow: number }>();
    const byDay = new Map<string, { label: string; used: number }>();
    for (const r of rows) {
      const cur = byRoom.get(r.room_id) ?? { roomName: r.room_name, building: r.building, capacity: r.capacity, booked: 0, used: 0, meetings: 0, noShow: 0 };
      cur.booked += Number(r.booked); cur.used += Number(r.used); cur.meetings += Number(r.meetings); cur.noShow += Number(r.no_show);
      byRoom.set(r.room_id, cur);
      const key = vnDayKey(r.day);
      const day = byDay.get(key) ?? { label: vnDayLabel(r.day), used: 0 };
      day.used += Number(r.used);
      byDay.set(key, day);
    }
    const rooms = [...byRoom.values()].sort((a, b) => a.roomName.localeCompare(b.roomName, 'vi'));
    const totals = rooms.reduce((t, r) => ({ booked: t.booked + r.booked, used: t.used + r.used, meetings: t.meetings + r.meetings, noShow: t.noShow + r.noShow }), { booked: 0, used: 0, meetings: 0, noShow: 0 });

    const tableRows = rooms.map((r) => ({
      roomName: r.roomName, building: r.building, capacity: r.capacity, meetingCount: r.meetings,
      bookedHours: round1(r.booked), usedHours: round1(r.used), utilizationRate: pct(r.used, r.booked), noShowCount: r.noShow,
    }));
    const paged = pageRows(tableRows, page, filters.q, ['roomName', 'building']);
    return {
      type: 'room-utilization',
      title: def.title,
      period: { from: filters.from, to: filters.to },
      filterLines: await describeFilters(this.dataSource, def, filters),
      kpis: [
        { key: 'meetingCount', label: 'Số cuộc họp', value: totals.meetings, format: 'number' },
        { key: 'utilizationRate', label: 'Tỷ lệ sử dụng', value: pct(totals.used, totals.booked), format: 'percent' },
        { key: 'noShowRate', label: 'Tỷ lệ không đến', value: pct(totals.noShow, totals.meetings), format: 'percent' },
        { key: 'usedHours', label: 'Tổng giờ dùng', value: round1(totals.used), format: 'hours' },
      ],
      charts: [
        { key: 'daily', data: [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, d]) => ({ date: d.label, usedHours: round1(d.used) })) },
        { key: 'byRoom', data: tableRows.map((r) => ({ name: r.roomName, utilizationRate: r.utilizationRate })) },
      ],
      columns: def.columns,
      rows: paged.rows,
      total: paged.total,
    };
  }
}
