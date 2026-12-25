import { hostNameSql } from '../../../common/utils/vpdt-host.util.js';
import { filterValues, type FilterSelection } from '../../../common/utils/filter-selection.js';
import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AuthzReadRepository } from '../../../modules/auth/repositories/authz-read.repository.js';
import { SCHOOL_APPROVER_DEPT_KEY } from '../../meetings/services/calendar-roles.service.js';
import { departmentSubtreeOfParam } from '../../../common/utils/department-tree.util';
import { ATTENDANCE_REPORT_ALL, ATTENDANCE_REPORT_UNIT } from '../constants/attendance-permissions.constant.js';
import { loadChannelsOfRoom } from '../../ivss/utils/room-channels.util.js';

export type PenaltyScope = 'unit' | 'school';

type Range = { from: Date; to: Date };

/** Cửa sổ lấy lượt camera nhận diện quanh phòng họp (phút trước giờ bắt đầu / sau giờ kết thúc). */
const SIGHTING_BEFORE_MIN = 30;
const SIGHTING_AFTER_MIN = 15;
const MAX_ACCESS_EVENTS = 2000;
/** Trần số dòng một lần xuất Excel: nhiều hơn thì trình duyệt không dựng nổi file. */
const MAX_EXPORT_ROWS = 50_000;

/**
 * Tổng hợp điểm trừ chuyên cần qua nhiều cuộc họp (3 mức: cá nhân / đơn vị / toàn trường).
 *
 * Quy ước: chỉ tính cuộc họp đã kết thúc (status completed hoặc end_time đã qua, không hủy)
 * có bật điểm danh. Mỗi thành viên (không từ chối lời mời) 1 dòng / cuộc họp:
 * lý do đã duyệt ⇒ "Có lý do" 0 điểm; có bản ghi điểm danh hợp lệ ⇒ điểm của bản ghi;
 * không có bản ghi ⇒ Vắng (điểm ABSENT). Lý do chờ duyệt / bị từ chối vẫn giữ điểm trừ.
 */
@Injectable()
export class AttendancePenaltyReportService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly authzRead: AuthzReadRepository,
  ) {}

  /** Phạm vi xem bảng tổng hợp của người dùng (null = chỉ xem của mình). */
  async resolveScope(
    userId: string,
  ): Promise<{ scope: PenaltyScope | null; departmentId: string | null; departmentIds: string[] }> {
    const { permissions } = await this.authzRead.getEffectiveRolesAndPermissions(userId);
    const [me] = await this.dataSource.query(
      `SELECT department_id, leadership_title FROM users WHERE id = $1`,
      [userId],
    );
    const [cfg] = await this.dataSource.query(
      `SELECT config_value FROM system_configs WHERE config_key = $1`,
      [SCHOOL_APPROVER_DEPT_KEY],
    );
    const isSchool =
      permissions.includes(ATTENDANCE_REPORT_ALL) ||
      !!me?.leadership_title ||
      (!!cfg?.config_value && cfg.config_value === me?.department_id);
    const ownDept: string | null = me?.department_id ?? null;
    if (isSchool) return { scope: 'school', departmentId: ownDept, departmentIds: [] };
    if (permissions.includes(ATTENDANCE_REPORT_UNIT)) {
      // Cùng phạm vi với các báo cáo khác: đơn vị mình là trưởng (manager_user_id, đồng bộ theo chuc_vu UEL)
      // + đơn vị con. Chưa được gán trưởng đơn vị nào ⇒ đơn vị mình thuộc về (như trước).
      const managed: Array<{ id: string }> = await this.dataSource.query(
        `SELECT id FROM departments WHERE manager_user_id = $1 AND deleted_at IS NULL ORDER BY department_name`,
        [userId],
      );
      const departmentIds = managed.length ? managed.map((d) => d.id) : ownDept ? [ownDept] : [];
      if (departmentIds.length) return { scope: 'unit', departmentId: departmentIds[0], departmentIds };
    }
    return { scope: null, departmentId: ownDept, departmentIds: [] };
  }

  /** Bộ lọc đơn vị theo phạm vi: unit ⇒ đơn vị quản lý (SQL mở rộng cây con); school ⇒ theo tham số. */
  private deptFilterOf(
    scope: PenaltyScope,
    unitDepts: string[],
    requested?: FilterSelection<string>,
  ): string[] | null {
    if (scope === 'unit') return unitDepts;
    return requested ? filterValues(requested) : null;
  }

  /** Mức 1 — cá nhân: tổng + danh sách từng cuộc họp. */
  async getUserDetail(actorId: string, targetUserId: string, fromRaw?: string, toRaw?: string) {
    const range = this.parseRange(fromRaw, toRaw);
    if (targetUserId !== actorId) {
      const { scope, departmentIds } = await this.resolveScope(actorId);
      // Trưởng đơn vị xem được người thuộc đơn vị mình hoặc đơn vị con (khớp bảng tổng hợp).
      const [target] =
        scope === 'unit'
          ? await this.dataSource.query(
              `SELECT 1 FROM users WHERE id = $1 AND department_id IN (${departmentSubtreeOfParam('$2')})`,
              [targetUserId, departmentIds],
            )
          : [];
      const allowed = scope === 'school' || (scope === 'unit' && !!target);
      if (!allowed) {
        throw new ForbiddenException({
          message: 'Bạn không có quyền xem điểm chuyên cần của người này',
          error: 'PERMISSION_DENIED',
        });
      }
    }
    const [user] = await this.dataSource.query(
      `SELECT u.id, u.full_name AS "fullName", u.email, d.department_name AS "departmentName"
         FROM users u LEFT JOIN departments d ON d.id = u.department_id WHERE u.id = $1`,
      [targetUserId],
    );
    const items = await this.dataSource.query(
      `${this.baseCte()}
       SELECT meeting_id AS "meetingId", meeting_code AS "meetingCode", title, start_time AS "startTime",
              end_time AS "endTime", meeting_phase AS phase,
              category, points, late_minutes AS "lateMinutes",
              excuse_status AS "excuseStatus", excuse_reason AS "excuseReason",
              excuse_review_note AS "excuseReviewNote"
         FROM rows WHERE user_id = $3
        ORDER BY start_time DESC`,
      [range.from, range.to, targetUserId],
    );
    return {
      from: range.from.toISOString(),
      to: range.to.toISOString(),
      user,
      summary: this.summarize(items),
      items: items.map((i: any) => ({ ...i, points: Number(i.points) })),
    };
  }

  /** Mức 2 / 3 — bảng tổng hợp theo người (đơn vị của trưởng phòng, hoặc toàn trường). */
  async getSummary(
    actorId: string,
    q: { from?: string; to?: string; departmentId?: FilterSelection<string>; search?: string },
  ) {
    const { scope, departmentIds: unitDepts } = await this.resolveScope(actorId);
    if (!scope) {
      throw new ForbiddenException({
        message: 'Chỉ trưởng đơn vị, P.HC, BGH hoặc quản trị được xem bảng tổng hợp',
        error: 'PERMISSION_DENIED',
      });
    }
    const range = this.parseRange(q.from, q.to);
    const deptFilter = this.deptFilterOf(scope, unitDepts, q.departmentId);
    const search = q.search?.trim() ? `%${q.search.trim().toLowerCase()}%` : null;

    const rows = await this.dataSource.query(
      `${this.baseCte()}
       SELECT u.id AS "userId", u.full_name AS "fullName", u.email, u.employee_code AS "employeeCode",
              u.position_title AS "positionTitle", d.id AS "departmentId", d.department_name AS "departmentName",
              COUNT(r.meeting_id)::int AS "totalMeetings",
              COUNT(*) FILTER (WHERE r.category = 'present')::int AS present,
              COUNT(*) FILTER (WHERE r.category = 'late')::int AS late,
              COUNT(*) FILTER (WHERE r.category = 'left_early')::int AS "leftEarly",
              COUNT(*) FILTER (WHERE r.category = 'absent')::int AS absent,
              COUNT(*) FILTER (WHERE r.category = 'excused')::int AS excused,
              COUNT(*) FILTER (WHERE r.category = 'not_arrived')::int AS "notArrived",
              COUNT(*) FILTER (WHERE r.category = 'upcoming')::int AS upcoming,
              COUNT(*) FILTER (WHERE r.excuse_status = 'pending')::int AS "pendingExcuses",
              COALESCE(SUM(r.points), 0)::int AS "totalPoints"
         FROM users u
         LEFT JOIN departments d ON d.id = u.department_id
         LEFT JOIN rows r ON r.user_id = u.id
        WHERE u.deleted_at IS NULL AND u.account_status = 'active'
          AND ($3::uuid[] IS NULL OR u.department_id IN (${departmentSubtreeOfParam('$3')}))
          AND ($4::text IS NULL OR lower(u.full_name) LIKE $4 OR lower(u.email) LIKE $4)
        GROUP BY u.id, d.id
       HAVING COUNT(r.meeting_id) > 0
        ORDER BY "totalPoints" ASC, u.full_name`,
      [range.from, range.to, deptFilter, search],
    );
    const departments = await this.listDepartments(scope, unitDepts);
    return {
      scope,
      from: range.from.toISOString(),
      to: range.to.toISOString(),
      departmentId: deptFilter,
      departments,
      rows,
      totals: {
        people: rows.length,
        totalPoints: rows.reduce((s: number, r: any) => s + Number(r.totalPoints), 0),
        late: rows.reduce((s: number, r: any) => s + r.late, 0),
        leftEarly: rows.reduce((s: number, r: any) => s + r.leftEarly, 0),
        absent: rows.reduce((s: number, r: any) => s + r.absent, 0),
        excused: rows.reduce((s: number, r: any) => s + r.excused, 0),
      },
    };
  }

  /**
   * Báo cáo theo cuộc họp (UEL 4.3): danh sách cuộc họp có điểm danh trong khoảng thời gian.
   * Trưởng đơn vị chỉ tính thành viên thuộc đơn vị mình; toàn trường lọc được theo đơn vị.
   */
  async getMeetingSummary(
    actorId: string,
    q: { from?: string; to?: string; departmentId?: FilterSelection<string>; search?: string },
  ) {
    const { scope, departmentIds: unitDepts } = await this.resolveScope(actorId);
    if (!scope) {
      throw new ForbiddenException({
        message: 'Chỉ trưởng đơn vị, P.HC, BGH hoặc quản trị được xem báo cáo theo cuộc họp',
        error: 'PERMISSION_DENIED',
      });
    }
    const range = this.parseRange(q.from, q.to);
    const deptFilter = this.deptFilterOf(scope, unitDepts, q.departmentId);
    const search = q.search?.trim() ? `%${q.search.trim().toLowerCase()}%` : null;

    const rows = await this.dataSource.query(
      `${this.baseCte()}
       SELECT r.meeting_id AS "meetingId", r.meeting_code AS "meetingCode", r.title,
              r.start_time AS "startTime", r.end_time AS "endTime",
              COALESCE(rm.room_name, hm.external_location) AS "roomName", ${hostNameSql('h', 'hm')} AS "hostName",
              r.meeting_phase AS phase,
              COUNT(*)::int AS invited,
              COUNT(*) FILTER (WHERE r.category = 'present')::int AS present,
              COUNT(*) FILTER (WHERE r.category = 'late')::int AS late,
              COUNT(*) FILTER (WHERE r.category = 'left_early')::int AS "leftEarly",
              COUNT(*) FILTER (WHERE r.category = 'absent')::int AS absent,
              COUNT(*) FILTER (WHERE r.category = 'excused')::int AS excused,
              COUNT(*) FILTER (WHERE r.category = 'not_arrived')::int AS "notArrived",
              COUNT(*) FILTER (WHERE r.category = 'upcoming')::int AS upcoming,
              COUNT(*) FILTER (WHERE r.excuse_status = 'pending')::int AS "pendingExcuses",
              COALESCE(SUM(r.points), 0)::int AS "totalPoints"
         FROM rows r
         JOIN users u ON u.id = r.user_id
         JOIN meetings hm ON hm.id = r.meeting_id
         LEFT JOIN users h ON h.id = COALESCE(hm.host_id, hm.organizer_id)
         LEFT JOIN rooms rm ON rm.id = r.room_id
        WHERE ($3::uuid[] IS NULL OR u.department_id IN (${departmentSubtreeOfParam('$3')}))
          AND ($4::text IS NULL OR lower(r.title) LIKE $4 OR lower(COALESCE(r.meeting_code, '')) LIKE $4)
        GROUP BY r.meeting_id, r.meeting_code, r.title, r.start_time, r.end_time, rm.room_name, hm.id, h.id, r.meeting_phase
        ORDER BY r.start_time DESC`,
      [range.from, range.to, deptFilter, search],
    );
    const departments = await this.listDepartments(scope, unitDepts);
    const sum = (k: string) => rows.reduce((s: number, r: any) => s + Number(r[k]), 0);
    return {
      scope,
      from: range.from.toISOString(),
      to: range.to.toISOString(),
      departmentId: deptFilter,
      departments,
      rows,
      totals: {
        meetings: rows.length,
        invited: sum('invited'),
        totalPoints: sum('totalPoints'),
        late: sum('late'),
        leftEarly: sum('leftEarly'),
        absent: sum('absent'),
        excused: sum('excused'),
      },
    };
  }

  /** Mỗi dòng một người của một cuộc họp trong kỳ, để xuất Excel. Cùng phạm vi với hai bảng tổng hợp ở trên. */
  async getAttendanceRecords(
    actorId: string,
    q: { from?: string; to?: string; departmentId?: FilterSelection<string>; search?: string },
  ) {
    const { scope, departmentIds: unitDepts } = await this.resolveScope(actorId);
    if (!scope) {
      throw new ForbiddenException({
        message: 'Chỉ trưởng đơn vị, P.HC, BGH hoặc quản trị được xuất danh sách điểm danh',
        error: 'PERMISSION_DENIED',
      });
    }
    const range = this.parseRange(q.from, q.to);
    const search = q.search?.trim() ? `%${q.search.trim().toLowerCase()}%` : null;
    const rows: Array<{ points: number | string }> = await this.dataSource.query(
      `${this.baseCte()}
       SELECT r.meeting_id AS "meetingId", r.meeting_code AS "meetingCode", r.title,
              r.start_time AS "startTime", r.end_time AS "endTime", r.meeting_phase AS phase,
              COALESCE(rm.room_name, hm.external_location) AS "roomName", ${hostNameSql('h', 'hm')} AS "hostName",
              u.id AS "userId", u.full_name AS "fullName", u.employee_code AS "employeeCode", u.email,
              d.department_name AS "departmentName",
              r.check_in_time AS "checkInTime", r.check_out_time AS "checkOutTime",
              r.category, r.late_minutes AS "lateMinutes", r.points,
              r.excuse_status AS "excuseStatus", r.excuse_reason AS "excuseReason",
              r.excuse_review_note AS "excuseReviewNote", r.record_note AS note
         FROM rows r
         JOIN users u ON u.id = r.user_id
         JOIN meetings hm ON hm.id = r.meeting_id
         LEFT JOIN departments d ON d.id = u.department_id
         LEFT JOIN users h ON h.id = COALESCE(hm.host_id, hm.organizer_id)
         LEFT JOIN rooms rm ON rm.id = r.room_id
        WHERE ($3::uuid[] IS NULL OR u.department_id IN (${departmentSubtreeOfParam('$3')}))
          AND ($4::text IS NULL OR lower(r.title) LIKE $4 OR lower(COALESCE(r.meeting_code, '')) LIKE $4)
        ORDER BY r.start_time DESC, r.meeting_id, u.full_name
        LIMIT $5`,
      [range.from, range.to, this.deptFilterOf(scope, unitDepts, q.departmentId), search, MAX_EXPORT_ROWS + 1],
    );
    if (rows.length > MAX_EXPORT_ROWS) {
      throw new BadRequestException({
        message: 'Khoảng thời gian này có quá nhiều dữ liệu để xuất một lần. Chọn khoảng ngắn hơn hoặc lọc theo phòng ban',
        error: 'TOO_MANY_ROWS',
      });
    }
    return rows.map((r) => ({ ...r, points: Number(r.points) }));
  }

  /** Chi tiết 1 cuộc họp: danh sách thành viên + tình trạng + điểm (cùng phạm vi đơn vị như trên). */
  async getPersonalMeetingHistory(actorId: string, meetingId: string) {
    return this.getMeetingDetail(actorId, meetingId, undefined, true);
  }

  async getMeetingDetail(actorId: string, meetingId: string, departmentId?: FilterSelection<string>, personalHistory = false) {
    let access: { scope: PenaltyScope | null; departmentIds: string[] };
    // Luồng lịch sử cá nhân: chỉ thấy bản thân; chủ trì/người tổ chức/thư ký thấy mọi thành viên
    // (xem cả đơn vị/toàn trường đi qua báo cáo điểm chuyên cần, không qua luồng này).
    if (personalHistory) access = { scope: 'unit', departmentIds: [] };
    else access = await this.resolveScope(actorId);
    const { scope, departmentIds: unitDepts } = access;
    if (!scope) {
      throw new ForbiddenException({
        message: 'Chỉ trưởng đơn vị, P.HC, BGH hoặc quản trị được xem báo cáo theo cuộc họp',
        error: 'PERMISSION_DENIED',
      });
    }
    const deptFilter = this.deptFilterOf(scope, unitDepts, departmentId);
    const [meeting] = await this.dataSource.query(
      `SELECT m.id, m.meeting_code AS "meetingCode", m.title, m.start_time AS "startTime", m.end_time AS "endTime",
              m.status, m.attendance_enabled AS "attendanceEnabled", COALESCE(rm.room_name, m.external_location) AS "roomName", ${hostNameSql('h', 'm')} AS "hostName",
              (SELECT string_agg(DISTINCT s.full_name, ', ') FROM users s
                WHERE s.id = m.secretary_id OR s.id IN (
                  SELECT sp.user_id FROM meeting_participants sp
                   WHERE sp.meeting_id = m.id AND sp.participant_role = 'note_taker'
                     AND sp.invitation_status <> 'declined')) AS "secretaryName",
              m.room_id AS "roomId", COALESCE(m.actual_end_time, m.end_time) AS "effectiveEnd",
              ${personalHistory ? `(m.organizer_id = $2 OR m.host_id = $2 OR m.secretary_id = $2 OR EXISTS (
                SELECT 1 FROM meeting_participants sp WHERE sp.meeting_id = m.id AND sp.user_id = $2
                  AND sp.invitation_status <> 'declined' AND sp.participant_role = 'note_taker'))` : 'false'} AS "isOrganizer"
         FROM meetings m
         LEFT JOIN rooms rm ON rm.id = m.room_id
         LEFT JOIN users h ON h.id = COALESCE(m.host_id, m.organizer_id)
        WHERE m.id = $1 AND m.deleted_at IS NULL ${personalHistory ? `AND (
          m.organizer_id = $2 OR m.host_id = $2 OR m.secretary_id = $2 OR EXISTS (
            SELECT 1 FROM meeting_participants member WHERE member.meeting_id = m.id
              AND member.user_id = $2 AND member.invitation_status <> 'declined'))
          AND (m.status IN ('completed', 'cancelled', 'in_progress')
               OR (m.status = 'scheduled' AND (m.end_time < NOW() OR m.start_time <= NOW())))` : 'AND m.attendance_enabled'}`,
      personalHistory ? [meetingId, actorId] : [meetingId],
    );
    if (!meeting) {
      throw new NotFoundException({
        message: personalHistory ? 'Không tìm thấy cuộc họp trong lịch sử của bạn' : 'Cuộc họp không tồn tại hoặc không bật điểm danh',
        error: 'MEETING_NOT_FOUND',
      });
    }
    // CTE lọc theo giờ bắt đầu: lấy khoảng ±1s quanh giờ họp
    const start = new Date(meeting.startTime).getTime();
    const canViewAll = !personalHistory || meeting.isOrganizer === true;
    const items = await this.dataSource.query(
      `${this.baseCte()}
       SELECT u.id AS "userId", u.full_name AS "fullName", u.email, u.employee_code AS "employeeCode",
              d.department_name AS "departmentName",
              r.check_in_time AS "checkInTime", r.check_out_time AS "checkOutTime",
              ${personalHistory ? "COALESCE(r.category, 'not_recorded') AS category" : 'r.category'}, r.points, r.late_minutes AS "lateMinutes",
              r.excuse_status AS "excuseStatus", r.excuse_reason AS "excuseReason",
              r.excuse_review_note AS "excuseReviewNote", r.record_note AS note,
              r.meeting_phase AS phase
         ${personalHistory ? `FROM users u LEFT JOIN rows r ON r.user_id = u.id AND r.meeting_id = $3::uuid` : 'FROM rows r JOIN users u ON u.id = r.user_id'}
         LEFT JOIN departments d ON d.id = u.department_id
        WHERE ${personalHistory ? `(u.id = $5::uuid OR ($4::boolean AND EXISTS (
          SELECT 1 FROM meeting_participants member WHERE member.meeting_id = $3::uuid
            AND member.user_id = u.id AND member.invitation_status <> 'declined')))` : `r.meeting_id = $3::uuid
          AND ($4::uuid[] IS NULL OR u.department_id IN (${departmentSubtreeOfParam('$4')}))`}
        ORDER BY r.points ASC, u.full_name`,
      [new Date(start - 1000), new Date(start + 1000), meetingId, personalHistory ? canViewAll : deptFilter,
        ...(personalHistory ? [actorId] : [])],
    );
    // Chỉ lấy nhật ký của những người đã vượt qua bộ lọc phạm vi ở trên.
    // Sự kiện HGVision đều ghi dưới thiết bị gom IVSS-BRIDGE ⇒ tìm camera thật qua channelId
    // (hgvision.camera_channel_map {camera_name: channelId} → iot_devices) để hiển thị đúng tên.
    const cameraOf = (alias: string, channelExpr: string) => `
         LEFT JOIN LATERAL (
           SELECT m.key AS camera_name
             FROM system_configs sc
            CROSS JOIN LATERAL jsonb_each_text(CASE WHEN jsonb_typeof(sc.config_json) = 'object'
                                                    THEN sc.config_json ELSE '{}'::jsonb END) m
            WHERE sc.config_key = 'hgvision.camera_channel_map' AND sc.is_active = true
              AND m.value = ${channelExpr}
            LIMIT 1) ${alias}n ON true
         LEFT JOIN LATERAL (
           SELECT rd.id, rd.device_code, rd.device_name
             FROM iot_devices rd
            WHERE ${alias}n.camera_name IS NOT NULL
              AND lower(trim(${alias}n.camera_name)) IN (lower(trim(rd.metadata_json->>'camera_name')),
                                                        lower(trim(rd.device_code)), lower(trim(rd.device_name)))
            ORDER BY (rd.metadata_json->>'camera_name' IS NOT NULL) DESC
            LIMIT 1) ${alias} ON true`;
    const hasImage = (e: string) => `(${e}.snapshot_file_id IS NOT NULL
                     OR NULLIF(${e}.payload_json->>'remoteImagePath', '') IS NOT NULL
                     OR NULLIF(${e}.payload_json->>'remotePlateImagePath', '') IS NOT NULL)`;
    const roomChannels = items.length ? await loadChannelsOfRoom(this.dataSource.manager, meeting.roomId) : [];
    const events = items.length ? await this.dataSource.query(
      `SELECT ae.id::text AS id, ae.user_id::text AS "userId", ae.event_time AS "eventTime",
              CASE WHEN ae.event_type = 'check_out' THEN 'leave' ELSE 'enter' END AS direction,
              CASE WHEN ae.source_type = 'kiosk' THEN 'kiosk' ELSE 'attendance' END AS source,
              COALESCE(fe.snapshot_event_id, ks.id) AS "snapshotEventId",
              COALESCE(ac.id, ae.device_id)::text AS "deviceId",
              CASE WHEN ac.id IS NOT NULL THEN ac.device_code WHEN acn.camera_name IS NOT NULL THEN NULL
                   ELSE ad.device_code END AS "deviceCode",
              CASE WHEN ac.id IS NOT NULL THEN COALESCE(NULLIF(ac.device_name, ''), acn.camera_name)
                   WHEN acn.camera_name IS NOT NULL THEN acn.camera_name
                   ELSE COALESCE(k.name, NULLIF(ad.device_name, ''), NULLIF(ae.metadata_json->>'cameraName', '')) END AS "deviceName"
         FROM attendance_events ae
         LEFT JOIN iot_devices ad ON ad.id = ae.device_id
         -- Quét ở máy điểm danh: tên máy và ảnh của đúng lượt quét đó.
         LEFT JOIN attendance_kiosks k ON ae.source_type = 'kiosk' AND k.id::text = ae.metadata_json->>'kioskId'
         LEFT JOIN LATERAL (
           SELECT s.id::text AS id FROM attendance_kiosk_scans s
            WHERE s.kiosk_id = k.id AND s.scanned_at = ae.event_time AND s.user_id = ae.user_id
              AND s.meeting_id = ae.meeting_id AND s.media_file_id IS NOT NULL
            LIMIT 1) ks ON true
         -- Điểm danh bằng camera: gắn lượt nhận diện gốc gần nhất (±2 phút) để lấy ảnh + camera.
         LEFT JOIN LATERAL (
           SELECT CASE WHEN ${hasImage('src')} THEN src.id::text END AS snapshot_event_id,
                  src.payload_json->>'channelId' AS channel_id
             FROM iot_device_events src
            WHERE ae.source_type = 'camera'
              AND src.payload_json->>'userId' = ae.user_id::text
              AND src.event_type = 'ivss_face_event'
              AND src.event_time BETWEEN ae.event_time - interval '2 minutes'
                                     AND ae.event_time + interval '2 minutes'
            ORDER BY abs(extract(epoch FROM src.event_time - ae.event_time)), ${hasImage('src')} DESC
            LIMIT 1) fe ON true
         ${cameraOf('ac', 'fe.channel_id')}
        WHERE ae.meeting_id = $1 AND ae.user_id = ANY($2::uuid[])
          AND ae.event_type IN ('check_in', 'check_out')
        UNION ALL
       SELECT e.id::text, e.payload_json->>'userId', e.event_time,
              -- Lượt camera của nhóm camera phòng (gồm camera hành lang): hướng cấu hình là luồng đi
              -- trong tòa nhà ⇒ chỉ "ghi nhận"; lượt gắn sẵn cuộc họp giữ hướng vào/ra như cũ.
              CASE WHEN e.meeting_id = $1 AND e.payload_json->>'direction' IN ('enter', 'leave')
                     AND NOT (e.payload_json->>'channelId' = ANY($4::text[]))
                   THEN e.payload_json->>'direction' ELSE 'seen' END, 'camera',
              CASE WHEN ${hasImage('e')} THEN e.id::text ELSE NULL END,
              COALESCE(ec.id, e.device_id)::text,
              CASE WHEN ec.id IS NOT NULL THEN ec.device_code WHEN ecn.camera_name IS NOT NULL THEN NULL
                   ELSE d.device_code END,
              CASE WHEN ec.id IS NOT NULL THEN COALESCE(NULLIF(ec.device_name, ''), ecn.camera_name)
                   WHEN ecn.camera_name IS NOT NULL THEN ecn.camera_name
                   ELSE NULLIF(d.device_name, '') END
         FROM iot_device_events e
         LEFT JOIN iot_devices d ON d.id = e.device_id
         ${cameraOf('ec', "e.payload_json->>'channelId'")}
        WHERE e.event_type = 'ivss_face_event'
          AND e.payload_json->>'userId' = ANY($3::text[])
          AND ((e.meeting_id = $1 AND e.payload_json->>'direction' IN ('enter', 'leave'))
            -- Nhóm camera liên quan phòng họp (trong phòng + hành lang gán phòng) quanh giờ họp.
            OR (e.payload_json->>'channelId' = ANY($4::text[])
                AND e.event_time BETWEEN $5::timestamptz AND $6::timestamptz))
        ORDER BY "eventTime" ASC, id ASC
        LIMIT ${MAX_ACCESS_EVENTS}`,
      [meetingId, items.map((i: any) => i.userId), items.map((i: any) => i.userId), roomChannels,
        new Date(start - SIGHTING_BEFORE_MIN * 60000),
        new Date(new Date(meeting.effectiveEnd ?? meeting.endTime).getTime() + SIGHTING_AFTER_MIN * 60000)],
    ) : [];
    const byUser = new Map<string, any[]>();
    for (const event of events) {
      const history = byUser.get(event.userId) ?? [];
      history.push(event);
      byUser.set(event.userId, history);
    }
    const list = items.map((i: any) => {
      const accessEvents = byUser.get(i.userId) ?? [];
      // Các mốc tổng hợp không được dùng để suy ra thời gian hiện diện liên tục.
      const enters = [i.checkInTime, ...accessEvents.filter(e => e.direction === 'enter' || e.direction === 'seen').map(e => e.eventTime)]
        .filter(Boolean).map(t => new Date(t).getTime()).filter(Number.isFinite);
      const leaves = [i.checkOutTime, ...accessEvents.filter(e => e.direction === 'leave' || e.direction === 'seen').map(e => e.eventTime)]
        .filter(Boolean).map(t => new Date(t).getTime()).filter(Number.isFinite);
      return { ...i, points: i.points == null ? null : Number(i.points), accessEvents,
        firstEntryTime: enters.length ? new Date(Math.min(...enters)).toISOString() : null,
        lastExitTime: leaves.length ? new Date(Math.max(...leaves)).toISOString() : null };
    });
    const { isOrganizer: _o, roomId: _r, effectiveEnd: _e, ...meetingOut } = meeting;
    return { meeting: meetingOut, canViewAll, summary: this.summarize(list), items: list };
  }

  private async listDepartments(scope: PenaltyScope, unitDepts: string[]) {
    return scope === 'school'
      ? this.dataSource.query(
          `SELECT id, department_name AS "departmentName" FROM departments
            WHERE deleted_at IS NULL ORDER BY department_name`,
        )
      : this.dataSource.query(
          `SELECT id, department_name AS "departmentName" FROM departments
            WHERE id = ANY($1::uuid[]) ORDER BY department_name`,
          [unitDepts],
        );
  }

  /**
   * CTE "rows": 1 dòng / (cuộc họp có điểm danh, thành viên) — cuộc họp đã kết thúc + mọi cuộc
   * họp trong ngày hôm nay (đang diễn ra / sắp diễn ra) để theo dõi ra vào real time.
   * Chưa kết thúc: chưa ghi nhận ⇒ 'not_arrived' (đang họp) / 'upcoming' (chưa tới giờ), chưa
   * trừ điểm; chỉ khi kết thúc mới chốt 'absent' + điểm theo quy định.
   * $1 = from, $2 = to (theo giờ bắt đầu họp; cuộc họp nhiều ngày đang diễn ra xem điều kiện cuối).
   */
  private baseCte() {
    return `
      WITH base AS (
        SELECT m.id AS meeting_id, m.meeting_code, m.title, m.start_time, m.end_time, m.host_id, m.room_id,
               m.attendee_scope,
               mp.user_id, mp.excuse_status, mp.excuse_reason, mp.excuse_review_note,
               ph.phase AS meeting_phase,
               ar.late_minutes, ar.penalty_points AS record_points,
               ar.check_in_time, ar.check_out_time, ar.note AS record_note,
               CASE
                 WHEN mp.excuse_status = 'approved' OR ar.violation_rule_code = 'EXCUSED' THEN 'excused'
                 WHEN ph.phase = 'upcoming' AND (ar.id IS NULL OR ar.attendance_status = 'absent') THEN 'upcoming'
                 WHEN ph.phase = 'in_progress' AND (ar.id IS NULL OR ar.attendance_status = 'absent') THEN 'not_arrived'
                 WHEN ar.id IS NULL THEN 'absent'
                 WHEN ar.attendance_status = 'left_early' OR ar.left_early THEN 'left_early'
                 WHEN ar.attendance_status = 'late' OR ar.is_late THEN 'late'
                 WHEN ar.attendance_status = 'absent' THEN 'absent'
                 ELSE 'present'
               END AS category
          FROM meetings m
          CROSS JOIN LATERAL (
            SELECT CASE
                     WHEN m.end_time < NOW() OR m.status = 'completed' THEN 'ended'
                     WHEN m.start_time <= NOW() THEN 'in_progress'
                     ELSE 'upcoming'
                   END AS phase
          ) ph
          JOIN meeting_participants mp ON mp.meeting_id = m.id AND mp.invitation_status <> 'declined'
          LEFT JOIN LATERAL (
            SELECT a.* FROM attendance_records a
             WHERE a.meeting_id = m.id AND a.user_id = mp.user_id AND a.attendance_status <> 'invalidated'
             ORDER BY a.updated_at DESC, a.created_at DESC LIMIT 1
          ) ar ON TRUE
         WHERE m.deleted_at IS NULL AND m.attendance_enabled
           AND m.status <> 'cancelled'
           AND (ph.phase = 'ended'
                OR (m.start_time AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
                   <= (NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date)
           -- Tính theo ngày bắt đầu. Riêng cuộc họp nhiều ngày đang diễn ra thì hiện cả khi bắt đầu từ trước,
           -- nếu khoảng đang xem có chứa hiện tại; chưa kết thúc nên chưa có điểm, tổng các kỳ không bị cộng trùng.
           AND ((m.start_time >= $1 AND m.start_time < $2)
                OR (m.start_time < $1 AND ph.phase = 'in_progress' AND NOW() >= $1 AND NOW() < $2))
      ),
      rows AS (
        -- Điểm: đã duyệt lý do / lịch toàn thể VPĐT (attendee_scope='ALL') ⇒ 0; bản ghi đã chốt ⇒ giữ; còn lại theo quy định, đã xét miễn trừ.
        SELECT b.*,
               CASE WHEN b.category = 'excused' OR b.attendee_scope = 'ALL' OR b.meeting_phase <> 'ended' THEN 0
                    ELSE COALESCE(b.record_points, fn_attendance_rule_points(b.user_id, CASE b.category
                           WHEN 'present' THEN 'PRESENT' WHEN 'late' THEN 'LATE'
                           WHEN 'left_early' THEN 'LEFT_EARLY' WHEN 'absent' THEN 'ABSENT' END), 0)
               END AS points
          FROM base b
      )`;
  }

  private summarize(items: Array<{ category: string; points: number | string; excuseStatus: string | null; phase?: string }>) {
    const count = (c: string) => items.filter((i) => i.category === c).length;
    return {
      totalMeetings: items.length,
      // Đã kết thúc ⇒ đã chốt tình trạng + điểm (cuộc họp trong ngày chưa kết thúc chưa tính).
      evaluatedMeetings: items.filter((i) => !i.phase || i.phase === 'ended').length,
      present: count('present'),
      late: count('late'),
      leftEarly: count('left_early'),
      absent: count('absent'),
      excused: count('excused'),
      notArrived: count('not_arrived'),
      upcoming: count('upcoming'),
      pendingExcuses: items.filter((i) => i.excuseStatus === 'pending').length,
      totalPoints: items.reduce((s, i) => s + Number(i.points), 0),
    };
  }

  /** Mặc định: tháng hiện tại (giờ VN). `to` tính hết ngày. */
  private parseRange(fromRaw?: string, toRaw?: string): Range {
    const now = new Date();
    const vn = new Date(now.getTime() + 7 * 3600 * 1000);
    const defFrom = new Date(Date.UTC(vn.getUTCFullYear(), vn.getUTCMonth(), 1) - 7 * 3600 * 1000);
    const defTo = new Date(Date.UTC(vn.getUTCFullYear(), vn.getUTCMonth() + 1, 1) - 7 * 3600 * 1000);
    const day = (s: string, addDays: number) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) {
        throw new BadRequestException({ message: 'Ngày phải có dạng YYYY-MM-DD', error: 'INVALID_DATE' });
      }
      const [y, mo, d] = s.split('-').map(Number);
      return new Date(Date.UTC(y, mo - 1, d + addDays) - 7 * 3600 * 1000);
    };
    const from = fromRaw ? day(fromRaw, 0) : defFrom;
    const to = toRaw ? day(toRaw, 1) : defTo;
    if (from >= to) {
      throw new BadRequestException({ message: 'Khoảng thời gian không hợp lệ', error: 'INVALID_RANGE' });
    }
    return { from, to };
  }
}
