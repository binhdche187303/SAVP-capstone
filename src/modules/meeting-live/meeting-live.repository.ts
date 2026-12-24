import { hostNameSql } from '../../common/utils/vpdt-host.util.js';
import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { PARTNER_DEPARTMENT_CODE } from '../../common/utils/partner-account.util.js';
import type {
  LiveMeeting,
  LiveShare,
  LiveShareKind,
} from './meeting-live.types.js';

const MEETING_COLUMNS = `
  m.id::text AS "id", m.title AS "title", m.room_id::text AS "roomId", r.room_name AS "roomName",
  m.status AS "status", m.start_time AS "startTime", m.end_time AS "endTime",
  m.actual_start_time AS "actualStartTime", m.actual_end_time AS "actualEndTime",
  m.organizer_id::text AS "organizerId", m.host_id::text AS "hostId", m.deleted_at AS "deletedAt"`;

const SHARE_COLUMNS = `
  s.id::text AS "id", s.meeting_id::text AS "meetingId", s.kind AS "kind", s.token_hash AS "tokenHash",
  s.password_hash AS "passwordHash", s.recipient_name AS "recipientName", s.revoked_at AS "revokedAt"`;

/** Camera của phòng: gắn trực tiếp, hoặc phục vụ thêm phòng đó (served_room_ids). */
const ROOM_CAMERA_WHERE = `
  d.device_type IN ('ip_camera', 'security_camera', 'door_camera', 'room_camera', 'anpr_camera', 'face_camera')
  AND (d.room_id = $1::uuid
       OR (jsonb_typeof(d.metadata_json->'served_room_ids') = 'array' AND d.metadata_json->'served_room_ids' ? $1::text))`;

export interface NewShare {
  meetingId: string;
  kind: LiveShareKind;
  tokenHash: string;
  passwordHash: string | null;
  recipientName: string | null;
  createdBy: string;
  userIds: string[];
}

export interface ShareViewer {
  name: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
}

export interface ShareRow {
  id: string;
  kind: LiveShareKind;
  recipients: string[];
  createdByName: string | null;
  createdAt: Date;
  revokedAt: Date | null;
  viewers: ShareViewer[];
}

export interface RoomCameraRow {
  deviceId: string;
  name: string;
  /** Tên camera trên HGVision — chỉ dùng trong BE. */
  cameraName: string;
}

export interface AttendeeRow {
  meetingId: string;
  userId: string;
  fullName: string;
  /** present | late | left_early; null = chưa điểm danh. */
  attendanceStatus: string | null;
  checkInTime: Date | null;
  lastDirection: 'enter' | 'leave' | null;
}

export type ActiveMeetingRow = LiveMeeting & {
  hostName: string | null;
  hasCamera: boolean;
};

/** Toàn bộ SQL của module live cuộc họp. */
@Injectable()
export class MeetingLiveRepository {
  constructor(private readonly dataSource: DataSource) {}

  async loadMeeting(id: string): Promise<LiveMeeting | null> {
    const rows: LiveMeeting[] = await this.dataSource.query(
      `SELECT ${MEETING_COLUMNS} FROM meetings m LEFT JOIN rooms r ON r.id = m.room_id WHERE m.id = $1`,
      [id],
    );
    return rows[0] ?? null;
  }

  async findShareById(id: string): Promise<LiveShare | null> {
    const rows: LiveShare[] = await this.dataSource.query(
      `SELECT ${SHARE_COLUMNS} FROM meeting_live_shares s WHERE s.id = $1`,
      [id],
    );
    return rows[0] ?? null;
  }

  async findShareByTokenHash(hash: string): Promise<LiveShare | null> {
    const rows: LiveShare[] = await this.dataSource.query(
      `SELECT ${SHARE_COLUMNS} FROM meeting_live_shares s WHERE s.token_hash = $1`,
      [hash],
    );
    return rows[0] ?? null;
  }

  /** Link tài khoản còn hiệu lực của cuộc họp mà người này nằm trong danh sách. */
  async findRecipientShareId(
    userId: string,
    meetingId: string,
  ): Promise<string | null> {
    const rows: { id: string }[] = await this.dataSource.query(
      `SELECT s.id::text AS id
         FROM meeting_live_shares s
         JOIN meeting_live_share_users su ON su.share_id = s.id
        WHERE s.meeting_id = $2 AND su.user_id = $1 AND s.kind = 'account' AND s.revoked_at IS NULL
        ORDER BY s.created_at LIMIT 1`,
      [userId, meetingId],
    );
    return rows[0]?.id ?? null;
  }

  /** Tên các tài khoản đang hoạt động trong danh sách id. */
  async activeUsers(
    ids: string[],
  ): Promise<{ id: string; fullName: string; isPartner: boolean }[]> {
    return this.dataSource.query(
      `SELECT u.id::text AS "id", u.full_name AS "fullName",
              COALESCE(d.department_code = $2, false) AS "isPartner"
         FROM users u LEFT JOIN departments d ON d.id = u.department_id AND d.deleted_at IS NULL
        WHERE u.id = ANY($1::uuid[]) AND u.deleted_at IS NULL AND u.account_status = 'active'
          AND (u.account_expires_at IS NULL OR u.account_expires_at > now())`,
      [ids, PARTNER_DEPARTMENT_CODE],
    );
  }

  /** Tạo cả nhóm link trong một giao dịch: lỗi một link thì không link nào được tạo. */
  async createShares(shares: NewShare[]): Promise<string[]> {
    return this.dataSource.transaction(async (em: EntityManager) => {
      const ids: string[] = [];
      for (const s of shares) {
        const [row]: { id: string }[] = await em.query(
          `INSERT INTO meeting_live_shares (meeting_id, kind, token_hash, password_hash, recipient_name, created_by)
           VALUES ($1, $2, $3, $4, $5, $6) RETURNING id::text AS id`,
          [
            s.meetingId,
            s.kind,
            s.tokenHash,
            s.passwordHash,
            s.recipientName,
            s.createdBy,
          ],
        );
        if (s.userIds.length > 0) {
          await em.query(
            `INSERT INTO meeting_live_share_users (share_id, user_id) SELECT $1, unnest($2::uuid[])`,
            [row.id, s.userIds],
          );
        }
        ids.push(row.id);
      }
      return ids;
    });
  }

  async listShares(meetingId: string): Promise<ShareRow[]> {
    return this.dataSource.query(
      `SELECT s.id::text AS "id", s.kind AS "kind",
              CASE WHEN s.kind = 'password' THEN ARRAY[s.recipient_name::text]
                   ELSE COALESCE((SELECT array_agg(u.full_name::text ORDER BY u.full_name)
                                    FROM meeting_live_share_users su JOIN users u ON u.id = su.user_id
                                   WHERE su.share_id = s.id), ARRAY[]::text[]) END AS "recipients",
              c.full_name AS "createdByName", s.created_at AS "createdAt", s.revoked_at AS "revokedAt",
              COALESCE((SELECT json_agg(json_build_object('name', x.name, 'firstSeenAt', x.first_at, 'lastSeenAt', x.last_at) ORDER BY x.first_at)
                          FROM (SELECT v.viewer_name AS name, MIN(v.started_at) AS first_at, MAX(v.last_seen_at) AS last_at
                                  FROM meeting_live_views v
                                 WHERE v.meeting_id = s.meeting_id
                                   AND (v.share_id = s.id
                                        -- Một người có thể nằm trong nhiều link: hiện lượt xem ở cả hai.
                                        OR (s.kind = 'account' AND v.user_id IN (
                                              SELECT lu.user_id FROM meeting_live_share_users lu WHERE lu.share_id = s.id)))
                                 GROUP BY v.user_id, v.viewer_name) x), '[]'::json) AS "viewers"
         FROM meeting_live_shares s
         LEFT JOIN users c ON c.id = s.created_by
        WHERE s.meeting_id = $1
        ORDER BY s.created_at DESC, s.id`,
      [meetingId],
    );
  }

  /** Thu hồi lần hai giữ nguyên thời điểm thu hồi đầu. */
  async revokeShare(id: string, userId: string): Promise<void> {
    await this.dataSource.query(
      `UPDATE meeting_live_shares SET revoked_at = now(), revoked_by = $2 WHERE id = $1 AND revoked_at IS NULL`,
      [id, userId],
    );
  }

  async roomCameras(roomId: string): Promise<RoomCameraRow[]> {
    return this.dataSource.query(
      `SELECT d.id::text AS "deviceId", d.device_name AS "name",
              COALESCE(NULLIF(d.metadata_json->>'camera_name', ''), d.device_code) AS "cameraName"
         FROM iot_devices d WHERE ${ROOM_CAMERA_WHERE}
        ORDER BY d.device_name, d.id`,
      [roomId],
    );
  }

  /**
   * Người trong danh sách họp (trừ người từ chối) kèm điểm danh và hướng vào/ra gần nhất.
   * Quét ở máy điểm danh trong phòng được tính như vừa đi vào.
   * Sự kiện lọc theo meeting_id nên hai cuộc họp chung camera không lẫn nhau; mốc event_time
   * chỉ để dùng được index theo giờ (bảng này rất lớn).
   */
  async attendees(meetingIds: string[]): Promise<AttendeeRow[]> {
    return this.dataSource.query(
      `WITH ev AS (
         SELECT DISTINCT ON (s.meeting_id, s.user_id) s.meeting_id, s.user_id, s.direction
           FROM (
             SELECT e.meeting_id, e.payload_json->>'userId' AS user_id, e.payload_json->>'direction' AS direction, e.event_time
               FROM iot_device_events e
              WHERE e.event_type = 'ivss_face_event'
                AND e.event_time >= (SELECT MIN(start_time) FROM meetings WHERE id = ANY($1::uuid[])) - interval '2 hours'
                AND e.meeting_id = ANY($1::uuid[]) AND e.payload_json->>'direction' IN ('enter', 'leave')
             UNION ALL
             SELECT k.meeting_id, k.user_id::text, 'enter', k.event_time
               FROM attendance_events k
              WHERE k.source_type = 'kiosk' AND k.meeting_id = ANY($1::uuid[])) s
          ORDER BY s.meeting_id, s.user_id, s.event_time DESC),
       ar AS (
         SELECT DISTINCT ON (a.meeting_id, a.user_id)
                a.meeting_id, a.user_id, a.attendance_status, a.check_in_time
           FROM attendance_records a
          WHERE a.meeting_id = ANY($1::uuid[]) AND a.attendance_status IN ('present', 'late', 'left_early')
          ORDER BY a.meeting_id, a.user_id, a.check_in_time NULLS LAST)
       SELECT DISTINCT ON (mp.meeting_id, u.full_name, mp.user_id)
              mp.meeting_id::text AS "meetingId", mp.user_id::text AS "userId", u.full_name AS "fullName",
              ar.attendance_status AS "attendanceStatus", ar.check_in_time AS "checkInTime",
              ev.direction AS "lastDirection"
         FROM meeting_participants mp
         JOIN users u ON u.id = mp.user_id
         LEFT JOIN ar ON ar.meeting_id = mp.meeting_id AND ar.user_id = mp.user_id
         LEFT JOIN ev ON ev.meeting_id = mp.meeting_id AND ev.user_id = mp.user_id::text
        WHERE mp.meeting_id = ANY($1::uuid[]) AND mp.invitation_status <> 'declined'
        ORDER BY mp.meeting_id, u.full_name, mp.user_id`,
      [meetingIds],
    );
  }

  /** Số người đã đến / tổng số, cùng cách tính với attendees() nhưng không cần hướng vào/ra. */
  async countArrived(
    meetingIds: string[],
  ): Promise<{ meetingId: string; arrived: number; total: number }[]> {
    return this.dataSource.query(
      `SELECT mp.meeting_id::text AS "meetingId", COUNT(DISTINCT mp.user_id)::int AS "total",
              COUNT(DISTINCT a.user_id)::int AS "arrived"
         FROM meeting_participants mp
         JOIN users u ON u.id = mp.user_id
         LEFT JOIN attendance_records a ON a.meeting_id = mp.meeting_id AND a.user_id = mp.user_id
              AND a.attendance_status IN ('present', 'late', 'left_early')
        WHERE mp.meeting_id = ANY($1::uuid[]) AND mp.invitation_status <> 'declined'
        GROUP BY mp.meeting_id`,
      [meetingIds],
    );
  }

  /** Cuộc họp đang trong khung giờ; trạng thái cuối cùng vẫn do liveWindow quyết định. */
  async activeMeetings(): Promise<ActiveMeetingRow[]> {
    return this.dataSource.query(
      `SELECT ${MEETING_COLUMNS}, ${hostNameSql('h', 'm')} AS "hostName",
              EXISTS (SELECT 1 FROM iot_devices d WHERE ${ROOM_CAMERA_WHERE.replaceAll('$1::uuid', 'm.room_id').replaceAll('$1::text', 'm.room_id::text')}) AS "hasCamera"
         FROM meetings m
         LEFT JOIN rooms r ON r.id = m.room_id
         LEFT JOIN users h ON h.id = COALESCE(m.host_id, m.organizer_id)
        WHERE m.deleted_at IS NULL AND m.end_time > now()
          AND LEAST(m.start_time, COALESCE(m.actual_start_time, m.start_time)) <= now()
        ORDER BY m.start_time, m.title`,
    );
  }

  /** Nối vào lần xem gần đây (dưới 5 phút) của cùng người, không thì mở dòng mới. */
  async touchView(v: {
    meetingId: string;
    shareId: string | null;
    userId: string | null;
    ip: string | null;
    userAgent: string | null;
  }): Promise<void> {
    const updated: [unknown[], number] = await this.dataSource.query(
      `UPDATE meeting_live_views SET last_seen_at = now()
        WHERE id = (SELECT id FROM meeting_live_views
                     WHERE meeting_id = $1 AND share_id IS NOT DISTINCT FROM $2::uuid
                       AND user_id IS NOT DISTINCT FROM $3::uuid AND ip_address IS NOT DISTINCT FROM $4::varchar
                       AND last_seen_at > now() - interval '5 minutes'
                     ORDER BY last_seen_at DESC LIMIT 1)
        RETURNING id`,
      [v.meetingId, v.shareId, v.userId, v.ip],
    );
    if (updated[1] > 0) return;
    await this.dataSource.query(
      `INSERT INTO meeting_live_views (meeting_id, share_id, user_id, viewer_name, ip_address, user_agent)
       VALUES ($1, $2::uuid, $3::uuid,
               LEFT(COALESCE((SELECT full_name FROM users WHERE id = $3::uuid),
                             (SELECT recipient_name FROM meeting_live_shares WHERE id = $2::uuid)), 150), $4, $5)`,
      [v.meetingId, v.shareId, v.userId, v.ip, v.userAgent],
    );
  }
}
