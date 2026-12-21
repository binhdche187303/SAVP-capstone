import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { VPDT_MAX_RANGE_DAYS, VPDT_SOURCE } from './vpdt-sync.service.js';
import { loadChannelsOfRoom } from '../ivss/utils/room-channels.util.js';

export type VpdtCategory = 'present' | 'late' | 'leftEarly' | 'absent' | 'excused' | 'unmarked';
export type VpdtEventStatus = 'PENDING' | 'IN_PROGRESS' | 'DONE' | 'CANCELLED';

/** 1 lượt ghi nhận vào/ra quanh khu vực phòng họp. */
export interface VpdtAccessLog {
  /** ISO +07:00 */
  thoiGian: string;
  /** vao | ra: mốc check-in/out điểm danh; ghi_nhan: lượt camera nhận diện (không suy hướng vào/ra phòng) */
  huong: 'vao' | 'ra' | 'ghi_nhan';
  camera: string | null;
  /** camera | diem_danh (mốc check-in/out của bản ghi điểm danh) */
  nguon: 'camera' | 'diem_danh';
}

export interface VpdtAttendeeItem {
  maCB: string | null;
  email: string | null;
  hoTen: string;
  donVi: string | null;
  gioVao: string | null;
  gioRa: string | null;
  treP: number | null;
  diemTru: number;
  ghiChu: string | null;
  lyDo: string | null;
  source: string | null;
  lichSuRaVao: VpdtAccessLog[];
}

export interface VpdtSummary {
  total: number;
  present: number;
  late: number;
  leftEarly: number;
  absent: number;
  excused: number;
  unmarked: number;
  totalPenalty: number;
  conclusion: string;
}

/** Cửa sổ lấy lượt camera quanh phòng họp: trước giờ bắt đầu / sau giờ kết thúc (phút). */
const ACCESS_BEFORE_MIN = 30;
const ACCESS_AFTER_MIN = 15;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const CATEGORIES: VpdtCategory[] = ['present', 'late', 'leftEarly', 'absent', 'excused', 'unmarked'];

/** HH:mm giờ VN. */
function hhmm(d: Date | string | null): string | null {
  if (!d) return null;
  const t = new Date(new Date(d).getTime() + 7 * 3600 * 1000);
  return t.toISOString().slice(11, 16);
}

/** ISO kèm +07:00. */
function vnIso(d: Date | string): string {
  const t = new Date(new Date(d).getTime() + 7 * 3600 * 1000);
  return `${t.toISOString().slice(0, 19)}+07:00`;
}

export function statusOf(m: { status: string; start_time: Date; end_time: Date }, now = new Date()): VpdtEventStatus {
  if (m.status === 'cancelled') return 'CANCELLED';
  if (m.status === 'completed' || new Date(m.end_time) <= now) return 'DONE';
  if (m.status === 'in_progress' || new Date(m.start_time) <= now) return 'IN_PROGRESS';
  return 'PENDING';
}

export function conclusionOf(s: Omit<VpdtSummary, 'conclusion'>, status: VpdtEventStatus): string {
  if (status === 'CANCELLED') return 'Lịch đã huỷ.';
  if (s.total === 0) return 'Chưa có danh sách thành viên.';
  if (status === 'PENDING' && s.unmarked === s.total) return 'Chưa diễn ra.';
  const attended = s.present + s.late + s.leftEarly;
  const pct = Math.round((attended / s.total) * 100);
  const parts = [`Tham dự ${attended}/${s.total} (${pct}%)`];
  const extra = [
    s.late && `trễ ${s.late}`,
    s.leftEarly && `về sớm ${s.leftEarly}`,
    s.absent && `vắng ${s.absent}`,
    s.excused && `có lý do ${s.excused}`,
    s.unmarked && `chưa điểm danh ${s.unmarked}`,
  ].filter(Boolean);
  if (extra.length) parts.push(extra.join(', '));
  if (s.totalPenalty) parts.push(`tổng điểm trừ ${s.totalPenalty}`);
  return `${parts.join('. ')}.`;
}

/**
 * Kết quả điểm danh lịch VPĐT cho bên VPĐT. Cách xếp loại/điểm giống báo cáo điểm trừ
 * (attendance-penalty-report.service): lý do được duyệt ⇒ excused/0đ; chưa có bản ghi ⇒ absent
 * sau khi họp xong, còn trước đó ⇒ unmarked; lịch toàn thể (attendee_scope='ALL') ⇒ 0đ.
 */
@Injectable()
export class VpdtPublicService {
  private readonly reportBase: string;

  constructor(
    private readonly dataSource: DataSource,
    config: ConfigService,
  ) {
    this.reportBase = config.get<string>('VPDT_REPORT_BASE_URL', '').replace(/\/+$/, '');
  }

  private reportUrl(meetingId: string): string | null {
    return this.reportBase ? `${this.reportBase}/meetings/${meetingId}` : null;
  }

  async eventAttendance(eventIdRaw: string) {
    // EventId VPĐT (số). Chấp nhận thêm mã cuộc họp SAVP (UUID) để thử với lịch tạo trực tiếp trên SAVP.
    const byMeetingId = UUID_RE.test(eventIdRaw);
    if (!byMeetingId && !/^\d{1,18}$/.test(eventIdRaw)) {
      throw new BadRequestException({ message: 'eventId phải là số (hoặc mã cuộc họp SAVP)', error: 'INVALID_EVENT_ID' });
    }
    const [m] = await this.dataSource.query(
      `SELECT m.id, m.external_event_id::text AS event_id, m.title, m.start_time, m.end_time, m.status,
              m.attendee_scope, m.external_synced_at, m.calendar_type, m.room_id,
              COALESCE(m.actual_end_time, m.end_time) AS effective_end,
              COALESCE(rm.room_name, m.external_location) AS location
         FROM meetings m LEFT JOIN rooms rm ON rm.id = m.room_id
        WHERE ${byMeetingId ? 'm.id = $2::uuid AND $1::text IS NOT NULL' : 'm.external_source = $1 AND m.external_event_id = $2'}
          AND m.deleted_at IS NULL`,
      [VPDT_SOURCE, eventIdRaw],
    );
    if (!m) {
      throw new NotFoundException({ message: 'EventId chưa được đồng bộ sang SAVP', error: 'EVENT_NOT_FOUND' });
    }
    const status = statusOf(m);
    const rows = await this.rows([m.id]);
    const logs = await this.accessLogs(m, rows.map((r) => r.user_id));
    const groups = Object.fromEntries(CATEGORIES.map((c) => [c, [] as VpdtAttendeeItem[]])) as Record<
      VpdtCategory,
      VpdtAttendeeItem[]
    >;
    for (const r of rows) groups[r.category as VpdtCategory].push({ ...this.item(r), lichSuRaVao: logs.get(r.user_id) ?? [] });
    return {
      ...this.header(m, status),
      meetingId: m.id,
      summary: this.summary(rows, status),
      groups,
      reportUrl: this.reportUrl(m.id),
    };
  }

  async rangeAttendance(from?: string, to?: string) {
    const re = /^\d{4}-\d{2}-\d{2}$/;
    if (!from || !to || !re.test(from) || !re.test(to) || to < from) {
      throw new BadRequestException({ message: 'from/to bắt buộc, dạng yyyy-MM-dd, to ≥ from', error: 'INVALID_RANGE' });
    }
    if ((Date.parse(to) - Date.parse(from)) / 86400000 > VPDT_MAX_RANGE_DAYS) {
      throw new BadRequestException({ message: `Tối đa ${VPDT_MAX_RANGE_DAYS} ngày`, error: 'RANGE_TOO_LONG' });
    }
    const meetings = await this.dataSource.query(
      `SELECT m.id, m.external_event_id::text AS event_id, m.title, m.start_time, m.end_time, m.status,
              m.attendee_scope, m.external_synced_at, m.calendar_type,
              COALESCE(rm.room_name, m.external_location) AS location
         FROM meetings m LEFT JOIN rooms rm ON rm.id = m.room_id
        WHERE m.external_source = $1 AND m.deleted_at IS NULL
          AND m.start_time >= $2 AND m.start_time < ($3::timestamptz + interval '1 day')
        ORDER BY m.start_time, m.external_event_id`,
      [VPDT_SOURCE, new Date(`${from}T00:00:00+07:00`), new Date(`${to}T00:00:00+07:00`)],
    );
    const rows = await this.rows(meetings.map((m: any) => m.id));
    const byMeeting = new Map<string, any[]>();
    for (const r of rows) {
      const list = byMeeting.get(r.meeting_id) ?? [];
      list.push(r);
      byMeeting.set(r.meeting_id, list);
    }
    return {
      from,
      to,
      total: meetings.length,
      events: meetings.map((m: any) => {
        const status = statusOf(m);
        return {
          ...this.header(m, status),
          summary: this.summary(byMeeting.get(m.id) ?? [], status),
          reportUrl: this.reportUrl(m.id),
        };
      }),
    };
  }

  private header(m: any, status: VpdtEventStatus) {
    return {
      eventId: m.event_id == null ? null : Number(m.event_id),
      title: m.title,
      calendarType: m.calendar_type,
      location: m.location ?? null,
      start: vnIso(m.start_time),
      end: vnIso(m.end_time),
      status,
      attendeeScope: m.attendee_scope,
      syncedAt: m.external_synced_at ? vnIso(m.external_synced_at) : null,
    };
  }

  private summary(rows: any[], status: VpdtEventStatus): VpdtSummary {
    const count = (c: VpdtCategory) => rows.filter((r) => r.category === c).length;
    const s = {
      total: rows.length,
      present: count('present'),
      late: count('late'),
      leftEarly: count('leftEarly'),
      absent: count('absent'),
      excused: count('excused'),
      unmarked: count('unmarked'),
      totalPenalty: rows.reduce((a, r) => a + Number(r.points), 0),
    };
    return { ...s, conclusion: conclusionOf(s, status) };
  }

  private item(r: any): Omit<VpdtAttendeeItem, 'lichSuRaVao'> {
    return {
      maCB: r.employee_code,
      email: r.email ?? null,
      hoTen: r.full_name,
      donVi: r.department_name,
      gioVao: hhmm(r.check_in_time),
      gioRa: hhmm(r.check_out_time),
      treP: r.late_minutes ?? null,
      diemTru: Number(r.points),
      ghiChu: r.note,
      lyDo: r.excuse_reason,
      source: r.source,
    };
  }

  /**
   * Lượt vào/ra của từng thành viên quanh khu vực phòng họp: mốc check-in/out của điểm danh +
   * lượt camera nhận diện (camera gắn cuộc họp, hoặc nhóm camera của phòng trong cửa sổ giờ họp).
   */
  private async accessLogs(m: any, userIds: string[]): Promise<Map<string, VpdtAccessLog[]>> {
    const out = new Map<string, VpdtAccessLog[]>();
    if (!userIds.length) return out;
    const channels = await loadChannelsOfRoom(this.dataSource.manager, m.room_id);
    const from = new Date(new Date(m.start_time).getTime() - ACCESS_BEFORE_MIN * 60000);
    const to = new Date(new Date(m.effective_end).getTime() + ACCESS_AFTER_MIN * 60000);
    const rows: Array<{ user_id: string; at: Date; dir: string; camera: string | null; src: string }> =
      await this.dataSource.query(
        `WITH cam_map AS (
           SELECT kv.key AS camera_name, kv.value AS channel_id
             FROM system_configs sc
            CROSS JOIN LATERAL jsonb_each_text(CASE WHEN jsonb_typeof(sc.config_json) = 'object'
                                                    THEN sc.config_json ELSE '{}'::jsonb END) kv
            WHERE sc.config_key = 'hgvision.camera_channel_map' AND sc.is_active = true)
         SELECT ae.user_id::text AS user_id, ae.event_time AS at,
                CASE WHEN ae.event_type = 'check_out' THEN 'ra' ELSE 'vao' END AS dir,
                -- Điểm danh bằng camera: thiết bị ghi là cầu nối HGVision ⇒ lấy camera thật từ lượt nhận diện gần nhất.
                COALESCE((SELECT cm.camera_name FROM cam_map cm WHERE cm.channel_id = fe.channel_id LIMIT 1),
                         NULLIF(d.device_name, ''), NULLIF(ae.metadata_json->>'cameraName', '')) AS camera,
                'diem_danh' AS src
           FROM attendance_events ae
           LEFT JOIN iot_devices d ON d.id = ae.device_id
           LEFT JOIN LATERAL (
             SELECT src.payload_json->>'channelId' AS channel_id
               FROM iot_device_events src
              WHERE ae.source_type = 'camera'
                AND src.event_type = 'ivss_face_event'
                AND src.payload_json->>'userId' = ae.user_id::text
                AND src.event_time BETWEEN ae.event_time - interval '2 minutes' AND ae.event_time + interval '2 minutes'
              ORDER BY abs(extract(epoch FROM src.event_time - ae.event_time))
              LIMIT 1) fe ON true
          WHERE ae.meeting_id = $1 AND ae.user_id = ANY($2::uuid[])
            AND ae.event_type IN ('check_in', 'check_out')
         UNION ALL
         SELECT e.payload_json->>'userId', e.event_time,
                -- Hướng của camera (channel_direction_map) là luồng đi trong tòa nhà, không phải vào/ra
                -- phòng họp ⇒ lượt camera chỉ là "ghi nhận"; vào/ra phòng lấy từ mốc điểm danh.
                'ghi_nhan',
                COALESCE((SELECT cm.camera_name FROM cam_map cm WHERE cm.channel_id = e.payload_json->>'channelId' LIMIT 1),
                         NULLIF(d.device_name, ''), e.payload_json->>'channelId'),
                'camera'
           FROM iot_device_events e
           LEFT JOIN iot_devices d ON d.id = e.device_id
          WHERE e.event_type = 'ivss_face_event'
            AND e.payload_json->>'userId' = ANY($3::text[])
            AND (e.meeting_id = $1
              OR (e.payload_json->>'channelId' = ANY($4::text[])
                  AND e.event_time BETWEEN $5::timestamptz AND $6::timestamptz))
          ORDER BY at ASC
          LIMIT 5000`,
        [m.id, userIds, userIds, channels, from, to],
      );
    for (const r of rows) {
      const list = out.get(r.user_id) ?? [];
      list.push({ thoiGian: vnIso(r.at), huong: r.dir as VpdtAccessLog['huong'], camera: r.camera, nguon: r.src as VpdtAccessLog['nguon'] });
      out.set(r.user_id, list);
    }
    return out;
  }

  /** 1 dòng / (cuộc họp, thành viên) — category + điểm. */
  private async rows(meetingIds: string[]): Promise<any[]> {
    if (!meetingIds.length) return [];
    return this.dataSource.query(
      `WITH base AS (
         SELECT m.id AS meeting_id, m.attendee_scope, m.status AS m_status, m.end_time,
                mp.user_id, mp.excuse_status, mp.excuse_reason,
                ar.late_minutes, ar.penalty_points AS record_points, ar.check_in_time, ar.check_out_time,
                ar.note, ar.attendance_source AS source,
                CASE
                  WHEN m.status = 'cancelled' THEN 'unmarked'
                  WHEN mp.excuse_status = 'approved' OR ar.violation_rule_code = 'EXCUSED' THEN 'excused'
                  WHEN ar.id IS NULL AND (m.end_time < NOW() OR (m.status = 'completed' AND m.start_time <= NOW())) THEN 'absent'
                  WHEN ar.id IS NULL THEN 'unmarked'
                  WHEN ar.attendance_status = 'left_early' OR ar.left_early THEN 'leftEarly'
                  WHEN ar.attendance_status = 'late' OR ar.is_late THEN 'late'
                  WHEN ar.attendance_status = 'absent' THEN 'absent'
                  WHEN ar.attendance_status = 'pending_review' THEN 'unmarked'
                  ELSE 'present'
                END AS category
           FROM meetings m
           JOIN meeting_participants mp ON mp.meeting_id = m.id AND mp.invitation_status <> 'declined'
           LEFT JOIN LATERAL (
             SELECT a.* FROM attendance_records a
              WHERE a.meeting_id = m.id AND a.user_id = mp.user_id AND a.attendance_status <> 'invalidated'
              ORDER BY a.updated_at DESC, a.created_at DESC LIMIT 1
           ) ar ON TRUE
          WHERE m.id = ANY($1::uuid[])
       )
       SELECT b.meeting_id, b.user_id::text AS user_id, b.category, u.email, b.late_minutes, b.check_in_time, b.check_out_time, b.note, b.source,
              b.excuse_reason, u.employee_code, u.full_name, d.department_name,
              CASE WHEN b.category IN ('excused', 'unmarked') OR b.attendee_scope = 'ALL' OR u.leadership_title = 'HIEU_TRUONG' THEN 0
                   ELSE COALESCE(b.record_points, vr.penalty_points, 0) END AS points
         FROM base b
         JOIN users u ON u.id = b.user_id
         LEFT JOIN departments d ON d.id = u.department_id
         LEFT JOIN attendance_violation_rules vr ON vr.rule_code = CASE b.category
           WHEN 'present' THEN 'PRESENT' WHEN 'late' THEN 'LATE'
           WHEN 'leftEarly' THEN 'LEFT_EARLY' WHEN 'absent' THEN 'ABSENT' END
        ORDER BY u.full_name`,
      [meetingIds],
    );
  }
}
