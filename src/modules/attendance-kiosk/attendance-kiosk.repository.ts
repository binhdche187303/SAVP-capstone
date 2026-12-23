import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { VPDT_SYSTEM_USER_CODE } from '../vpdt-sync/vpdt-sync.service.js';
import { KIOSK_EARLY_MINUTES } from './attendance-kiosk.constants.js';
import type {
  Kiosk,
  KioskInput,
  KioskListItem,
  KioskScanItem,
  KioskMeeting,
} from './attendance-kiosk.types.js';

const KIOSK_COLUMNS = `
  k.id::text AS "id", k.name AS "name", k.room_id::text AS "roomId", r.room_name AS "roomName"`;
const KIOSK_FROM = `
  attendance_kiosks k LEFT JOIN rooms r ON r.id = k.room_id AND r.deleted_at IS NULL`;

export interface KioskRecord {
  id: string;
  isPresent: boolean;
  /** Đã có người sửa tay (verified_by). */
  confirmed: boolean;
  checkInTime: Date | null;
}

export interface Invitee {
  meetingId: string;
  userId: string;
  fullName: string;
}

/** Mọi câu SQL của máy điểm danh. */
@Injectable()
export class AttendanceKioskRepository {
  constructor(private readonly dataSource: DataSource) {}

  async findByTokenHash(
    hash: string,
  ): Promise<(Kiosk & { deviceHash: string | null }) | null> {
    const rows: (Kiosk & { deviceHash: string | null })[] =
      await this.dataSource.query(
        `SELECT ${KIOSK_COLUMNS}, k.device_hash AS "deviceHash"
           FROM ${KIOSK_FROM} WHERE k.token_hash = $1 AND k.revoked_at IS NULL`,
        [hash],
      );
    return rows[0] ?? null;
  }

  /** Gắn link với máy đầu tiên mở nó. false: đã có máy khác giành trước. */
  async pairDevice(id: string, deviceHash: string): Promise<boolean> {
    return this.changed(
      `UPDATE attendance_kiosks SET device_hash = $2
        WHERE id = $1 AND device_hash IS NULL AND revoked_at IS NULL RETURNING id`,
      [id, deviceHash],
    );
  }

  async touch(id: string): Promise<void> {
    await this.dataSource.query(
      `UPDATE attendance_kiosks SET last_seen_at = now()
        WHERE id = $1 AND (last_seen_at IS NULL OR last_seen_at < now() - interval '1 minute')`,
      [id],
    );
  }

  async roomName(roomId: string): Promise<string | null> {
    const rows: { name: string }[] = await this.dataSource.query(
      `SELECT room_name AS name FROM rooms WHERE id = $1 AND deleted_at IS NULL AND is_active = true`,
      [roomId],
    );
    return rows[0]?.name ?? null;
  }

  async insert(
    k: KioskInput & { tokenHash: string; createdBy: string },
  ): Promise<string> {
    const rows: { id: string }[] = await this.dataSource.query(
      `INSERT INTO attendance_kiosks (name, room_id, token_hash, created_by, note)
       VALUES ($1, $2, $3, $4, $5) RETURNING id::text AS id`,
      [k.name, k.roomId, k.tokenHash, k.createdBy, k.note],
    );
    return rows[0].id;
  }

  async update(id: string, k: KioskInput): Promise<boolean> {
    return this.changed(
      `UPDATE attendance_kiosks SET name = $2, room_id = $3, note = $4
        WHERE id = $1 AND revoked_at IS NULL RETURNING id`,
      [id, k.name, k.roomId, k.note],
    );
  }

  /** Chuỗi link mới thay chuỗi cũ và bỏ gắn máy cũ. */
  async renew(id: string, tokenHash: string): Promise<boolean> {
    return this.changed(
      `UPDATE attendance_kiosks SET token_hash = $2, device_hash = NULL, last_seen_at = NULL
        WHERE id = $1 AND revoked_at IS NULL RETURNING id`,
      [id, tokenHash],
    );
  }

  async revoke(id: string): Promise<boolean> {
    return this.changed(
      `UPDATE attendance_kiosks SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL RETURNING id`,
      [id],
    );
  }

  /** Xóa mềm, kèm thu hồi: lịch sử điểm danh vẫn cần tên máy và ảnh lúc quét. */
  async remove(id: string): Promise<boolean> {
    return this.changed(
      `UPDATE attendance_kiosks SET deleted_at = now(), revoked_at = COALESCE(revoked_at, now())
        WHERE id = $1 AND deleted_at IS NULL RETURNING id`,
      [id],
    );
  }

  async list(): Promise<KioskListItem[]> {
    return this.dataSource.query(
      `SELECT ${KIOSK_COLUMNS}, k.device_hash IS NOT NULL AS "paired", k.last_seen_at AS "lastSeenAt",
              k.created_at AS "createdAt", k.revoked_at AS "revokedAt", k.note AS "note"
         FROM ${KIOSK_FROM} WHERE k.deleted_at IS NULL ORDER BY k.revoked_at IS NOT NULL, r.room_name, k.name`,
    );
  }

  /** Lịch hôm nay (giờ Việt Nam) của phòng, gồm cuộc kéo qua nửa đêm và cuộc đang sắp nhận điểm danh. */
  async roomMeetings(roomId: string, now: Date): Promise<KioskMeeting[]> {
    return this.dataSource.query(
      `WITH d AS (
         SELECT date_trunc('day', $2::timestamptz AT TIME ZONE 'Asia/Ho_Chi_Minh') AT TIME ZONE 'Asia/Ho_Chi_Minh' AS day_start)
       SELECT m.id::text AS "id", m.title AS "title", h.full_name AS "hostName",
              m.start_time AS "startTime", m.end_time AS "endTime", m.actual_end_time AS "actualEndTime",
              m.status AS "status", m.attendance_enabled AS "attendanceEnabled",
              c.arrived AS "arrived", c.total AS "total"
         FROM d, meetings m
         LEFT JOIN users h ON h.id = COALESCE(m.host_id, m.organizer_id)
              AND h.employee_code IS DISTINCT FROM $4
        CROSS JOIN LATERAL (
              SELECT COUNT(DISTINCT mp.user_id)::int AS total, COUNT(DISTINCT a.user_id)::int AS arrived
                FROM meeting_participants mp
                LEFT JOIN attendance_records a ON a.meeting_id = mp.meeting_id AND a.user_id = mp.user_id
                     AND a.attendance_status IN ('present', 'late', 'left_early')
               WHERE mp.meeting_id = m.id AND mp.invitation_status <> 'declined') c
        WHERE m.room_id = $1 AND m.deleted_at IS NULL AND m.status <> 'cancelled'
          AND COALESCE(m.actual_end_time, m.end_time) >= d.day_start
          AND m.start_time < GREATEST(d.day_start + interval '1 day', $2::timestamptz + make_interval(mins => $3::int))
        ORDER BY m.start_time, m.title`,
      [roomId, now, KIOSK_EARLY_MINUTES, VPDT_SYSTEM_USER_CODE],
    );
  }

  /**
   * Người có mã khuôn mặt này trong danh sách họp; dự nhiều cuộc thì lấy cuộc đứng trước trong
   * meetingIds. Mã trên HGVision = mã cán bộ, thiếu thì là users.id (hgvision-face-sync).
   */
  async findInvitee(
    faceIdent: string,
    meetingIds: string[],
  ): Promise<Invitee | null> {
    const rows: Invitee[] = await this.dataSource.query(
      `SELECT mp.meeting_id::text AS "meetingId", u.id::text AS "userId", u.full_name AS "fullName"
         FROM meeting_participants mp JOIN users u ON u.id = mp.user_id
        WHERE mp.meeting_id = ANY($2::uuid[]) AND mp.invitation_status <> 'declined'
          AND u.deleted_at IS NULL
          AND COALESCE(NULLIF(TRIM(u.employee_code), ''), u.id::text) = $1
        ORDER BY array_position($2::uuid[], mp.meeting_id) LIMIT 1`,
      [faceIdent.trim(), meetingIds],
    );
    return rows[0] ?? null;
  }

  async findRecord(
    meetingId: string,
    userId: string,
  ): Promise<KioskRecord | null> {
    const rows: KioskRecord[] = await this.dataSource.query(
      `SELECT id::text AS "id", is_present AS "isPresent", verified_by IS NOT NULL AS "confirmed",
              check_in_time AS "checkInTime"
         FROM attendance_records WHERE meeting_id = $1 AND user_id = $2
        ORDER BY is_present DESC, check_in_time NULLS LAST LIMIT 1`,
      [meetingId, userId],
    );
    return rows[0] ?? null;
  }

  async seenAgain(recordId: string, at: Date): Promise<void> {
    await this.dataSource.query(
      `UPDATE attendance_records
          SET last_detected_at = GREATEST(COALESCE(last_detected_at, $2), $2), updated_at = now()
        WHERE id = $1`,
      [recordId, at],
    );
  }

  /** Bản ghi vắng/chờ xét chưa ai xác nhận → có mặt. false: vừa bị sửa tay hoặc đã có mặt. */
  async markPresent(
    recordId: string,
    v: { at: Date; isLate: boolean; lateMinutes: number },
  ): Promise<boolean> {
    return this.changed(
      `UPDATE attendance_records
          SET check_in_method = 'kiosk', attendance_source = 'camera', check_in_time = $2::timestamptz,
              first_detected_at = COALESCE(first_detected_at, $2::timestamptz), last_detected_at = $2::timestamptz,
              is_present = true, is_late = $3::boolean, late_minutes = $4::int,
              attendance_status = CASE WHEN $3::boolean THEN 'late' ELSE 'present' END, updated_at = now()
        WHERE id = $1 AND is_present = false AND verified_by IS NULL RETURNING id`,
      [recordId, v.at, v.isLate, v.lateMinutes],
    );
  }

  async addEvent(e: {
    meetingId: string;
    recordId: string;
    userId: string;
    roomId: string;
    kioskId: string;
    eventType: 'check_in' | 'face_detected';
    at: Date;
  }): Promise<void> {
    await this.dataSource.query(
      `INSERT INTO attendance_events
         (meeting_id, attendance_record_id, user_id, room_id, event_type, event_time, source_type, metadata_json)
       VALUES ($1, $2, $3, $4, $5, $6, 'kiosk', jsonb_build_object('kioskId', $7::text))`,
      [
        e.meetingId,
        e.recordId,
        e.userId,
        e.roomId,
        e.eventType,
        e.at,
        e.kioskId,
      ],
    );
  }

  async addScan(s: {
    kioskId: string;
    meetingId: string;
    userId: string;
    at: Date;
    score: number;
    mediaFileId: string | null;
  }): Promise<void> {
    await this.dataSource.query(
      `INSERT INTO attendance_kiosk_scans (kiosk_id, meeting_id, user_id, scanned_at, score, media_file_id)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [s.kioskId, s.meetingId, s.userId, s.at, s.score, s.mediaFileId],
    );
  }

  /** Các lượt điểm danh qua máy trong một ngày (giờ Việt Nam), mới nhất trước. */
  async scans(kioskId: string, date: string): Promise<KioskScanItem[]> {
    return this.dataSource.query(
      `SELECT s.id::text AS "id", s.scanned_at AS "scannedAt", u.full_name AS "fullName",
              m.title AS "meetingTitle", s.score::float8 AS "score", s.media_file_id IS NOT NULL AS "hasPhoto"
         FROM attendance_kiosk_scans s
         JOIN users u ON u.id = s.user_id
         JOIN meetings m ON m.id = s.meeting_id
        WHERE s.kiosk_id = $1
          AND s.scanned_at >= ($2::date)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'
          AND s.scanned_at < ($2::date + 1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'
        ORDER BY s.scanned_at DESC LIMIT 1000`,
      [kioskId, date],
    );
  }

  async scanPhotoKey(scanId: string): Promise<string | null> {
    const rows: { key: string }[] = await this.dataSource.query(
      `SELECT f.storage_key AS key
         FROM attendance_kiosk_scans s JOIN media_files f ON f.id = s.media_file_id
        WHERE s.id = $1 AND f.deleted_at IS NULL`,
      [scanId],
    );
    return rows[0]?.key ?? null;
  }

  /** TypeORM trả [rows, số dòng] cho câu UPDATE ... RETURNING. */
  private async changed(sql: string, params: unknown[]): Promise<boolean> {
    const [rows]: [unknown[], number] = await this.dataSource.query(
      sql,
      params,
    );
    return rows.length > 0;
  }
}
