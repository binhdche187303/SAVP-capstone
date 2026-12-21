import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { realCameraJoin } from '../../ivss/utils/real-camera.sql.js';

const TZ = 'Asia/Ho_Chi_Minh';
/** Khoảng lọc tối đa — tránh quét quá nhiều sự kiện khuôn mặt trong một lần. */
export const CAMPUS_PRESENCE_MAX_DAYS = 93;
/** Lần ghi nhận cuối trong khoảng này (và không phải lượt ra cổng) ⇒ coi là "đang có mặt". */
export const CAMPUS_PRESENT_WINDOW_MIN = 60;

export interface CampusPresenceRow {
  userId: string;
  fullName: string;
  employeeCode: string | null;
  roleName: string | null;
  firstSeen: string;
  lastSeen: string;
  lastLocation: string | null;
  lastSource: 'face' | 'gate';
  lastDirection: 'enter' | 'leave' | null;
  plateNumber: string | null;
  sightings: number;
  days: number;
  minutes: number;
  isPresent: boolean;
}

export interface CampusPresenceResult {
  from: string;
  to: string;
  summary: { present: number; arrivals: number; people: number; totalMinutes: number };
  rows: CampusPresenceRow[];
}

/**
 * Hiện diện khuôn viên theo MỌI camera (không chỉ camera cổng — camera cổng đặt chụp biển số,
 * hầu như không nhận được mặt người). Mỗi người, mỗi ngày (giờ VN): lần đầu được nhận diện ở bất
 * kỳ camera nào hoặc qua cổng (ANPR / khuôn mặt) = giờ vào, lần cuối = giờ ra; thời gian hiện
 * diện = cuối − đầu (ước lượng: rời trường giữa ngày rồi quay lại vẫn tính liền).
 */
@Injectable()
export class CampusPresenceService {
  constructor(private readonly dataSource: DataSource) {}

  async list(from: string, to: string): Promise<CampusPresenceResult> {
    const f = from.slice(0, 10);
    const t = to.slice(0, 10);
    const days = (Date.parse(t) - Date.parse(f)) / 86_400_000 + 1;
    if (!Number.isFinite(days) || days < 1) {
      throw new BadRequestException({ code: 'INVALID_RANGE', message: 'Khoảng ngày không hợp lệ' });
    }
    if (days > CAMPUS_PRESENCE_MAX_DAYS) {
      throw new BadRequestException({
        code: 'RANGE_TOO_LONG',
        message: `Khoảng lọc tối đa ${CAMPUS_PRESENCE_MAX_DAYS} ngày`,
      });
    }

    const rows: Array<Record<string, unknown>> = await this.dataSource.manager.query(
      `WITH bounds AS (
         SELECT ($1::date::timestamp AT TIME ZONE '${TZ}') AS lo,
                (($2::date + 1)::timestamp AT TIME ZONE '${TZ}') AS hi),
       sight AS (
         SELECT (e.payload_json->>'userId')::uuid AS uid, e.event_time AS t, 'face' AS src, e.id AS event_id,
                NULL::uuid AS gate_id
           FROM iot_device_events e, bounds b
          WHERE e.event_type = 'ivss_face_event'
            AND e.event_time >= b.lo AND e.event_time < b.hi
            AND e.payload_json->>'userId' ~ '^[0-9a-fA-F-]{36}$'
         UNION ALL
         SELECT g.user_id, g.access_time, 'gate', NULL, g.id
           FROM gate_access_logs g, bounds b
          WHERE g.user_id IS NOT NULL AND g.access_time >= b.lo AND g.access_time < b.hi),
       daily AS (
         SELECT uid, (t AT TIME ZONE '${TZ}')::date AS d, min(t) AS first_t, max(t) AS last_t, count(*) AS n
           FROM sight GROUP BY 1, 2),
       per AS (
         SELECT uid, sum(extract(epoch FROM last_t - first_t)) / 60 AS minutes,
                min(first_t) AS first_seen, max(last_t) AS last_seen, sum(n) AS sightings, count(*) AS days
           FROM daily GROUP BY uid),
       last_ev AS (
         SELECT DISTINCT ON (uid) uid, src, event_id, gate_id FROM sight ORDER BY uid, t DESC)
       SELECT per.uid AS user_id, u.full_name, u.employee_code,
              COALESCE(NULLIF(u.position_title, ''),
                       (SELECT r.role_name FROM user_roles ur JOIN roles r ON r.id = ur.role_id
                         WHERE ur.user_id = u.id AND ur.is_active ORDER BY r.role_name LIMIT 1)) AS role_name,
              per.first_seen, per.last_seen, round(per.minutes)::int AS minutes,
              per.sightings::int AS sightings, per.days::int AS days,
              le.src AS last_source, g.direction AS last_direction,
              CASE WHEN le.src = 'gate' THEN gz.zone_name
                   ELSE COALESCE(NULLIF(rc.device_name, ''), rcn.camera_name) END AS last_location,
              (SELECT g2.plate_number FROM gate_access_logs g2, bounds b
                WHERE g2.user_id = per.uid AND g2.plate_number IS NOT NULL
                  AND g2.access_time >= b.lo AND g2.access_time < b.hi
                ORDER BY g2.access_time DESC LIMIT 1) AS plate_number
         FROM per
         JOIN users u ON u.id = per.uid AND u.deleted_at IS NULL
         JOIN last_ev le ON le.uid = per.uid
         LEFT JOIN gate_access_logs g ON g.id = le.gate_id
         LEFT JOIN zones gz ON gz.id = g.zone_id
         LEFT JOIN iot_device_events fe ON fe.id = le.event_id
         LEFT JOIN iot_devices fd ON fd.id = fe.device_id
         ${realCameraJoin('rc', 'fe.payload_json', 'fd')}
        ORDER BY per.last_seen DESC`,
      [f, t],
    );

    const now = Date.now();
    const result = rows.map((r): CampusPresenceRow => {
      const lastSeen = new Date(r.last_seen as string);
      const lastDirection = (r.last_direction as 'enter' | 'leave' | null) ?? null;
      return {
        userId: String(r.user_id),
        fullName: String(r.full_name),
        employeeCode: (r.employee_code as string) ?? null,
        roleName: (r.role_name as string) ?? null,
        firstSeen: new Date(r.first_seen as string).toISOString(),
        lastSeen: lastSeen.toISOString(),
        lastLocation: (r.last_location as string) ?? null,
        lastSource: r.last_source === 'gate' ? 'gate' : 'face',
        lastDirection,
        plateNumber: (r.plate_number as string) ?? null,
        sightings: Number(r.sightings) || 0,
        days: Number(r.days) || 0,
        minutes: Number(r.minutes) || 0,
        isPresent:
          now - lastSeen.getTime() <= CAMPUS_PRESENT_WINDOW_MIN * 60_000 && lastDirection !== 'leave',
      };
    });
    return {
      from: f,
      to: t,
      summary: {
        present: result.filter((r) => r.isPresent).length,
        arrivals: result.reduce((s, r) => s + r.days, 0),
        people: result.length,
        totalMinutes: result.reduce((s, r) => s + r.minutes, 0),
      },
      rows: result,
    };
  }
}
