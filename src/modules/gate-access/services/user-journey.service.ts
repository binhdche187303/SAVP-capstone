import { realCameraJoin, realCameraSelect } from '../../ivss/utils/real-camera.sql.js';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  AuditLogEntity,
  AuditLogSeverity,
} from '../../administration/entities/audit-log.entity.js';
import type {
  UserJourneyEventDto,
  UserJourneyResponseDto,
} from '../dto/user-journey-response.dto.js';

interface GateRow {
  access_time: Date | string;
  direction: string | null;
  plate_number: string | null;
  zone_name: string | null;
  /** FK trực tiếp → iot_device_events.id (có thể NULL nếu caller ghi log không truyền). */
  source_event_id: string | null;
  device_id?: string | null;
}

interface MeetingRow {
  id: string;
  device_id?: string | null;
  event_time: Date | string;
  direction: string | null;
  /** roomId đã resolve (e.room_id ⊕ payload.roomId) — khoá gộp phiên. Query đã lọc NOT NULL. */
  room_key: string;
  room_name: string | null;
  meeting_id: string | null;
  /** Tiêu đề cuộc họp người này ĐÃ ĐƯỢC ĐIỂM DANH (query chỉ trả event thuộc cuộc họp đó). */
  meeting_title?: string | null;
  attendance_status?: string | null;
}

/** Lượt quét ở máy điểm danh; id = lượt quét có ảnh, null khi không có ảnh. */
interface KioskRow extends Omit<MeetingRow, 'id'> {
  id: string | null;
  kiosk_name: string | null;
}

interface ConfigRow {
  config_value: string | null;
}

interface ZoneRow {
  event_time: Date | string;
  event_type: string | null;
  zone_name: string | null;
  /**
   * [FIX 2026-08-18] FK → iot_device_events.id, đọc từ metadata_json.sourceEventId (ghi bởi
   * onFaceEvent() khi gọi writeAppearEvent() — xem ivss-presence-ingestion.service.ts).
   * KHÔNG phải cột riêng của zone_presence_events (bảng này không có snapshot_file_id) —
   * event gốc (kèm ảnh, nếu bridge có gửi) nằm ở iot_device_events, zone chỉ giữ tham chiếu
   * qua metadata. Có thể NULL (dữ liệu cũ trước khi field này được ghi, hoặc appear event
   * hiếm khi thiếu — xử lý null-safe y hệt gate/meeting).
   */
  source_event_id: string | null;
  device_id?: string | null;
}

interface UserRow {
  full_name: string | null;
}

const FACE_EVENT_TYPE = 'ivss_face_event';

/** Khoảng ngày tối đa cho {@link UserJourneyService.getUserJourneyRange}. */
const MAX_RANGE_DAYS = 31;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * V3 — ngưỡng tách phiên RIÊNG của journey. KHÔNG dùng chung với luồng hiện diện họp.
 *
 * V2 từng tái dùng `ivss.presence.gap_threshold_seconds`. Test production cho thấy SAI:
 * key đó = 120s, phục vụ báo cáo HỌP (cần mịn, đo chính xác vào/ra một cuộc họp). Áp vào
 * timeline NGÀY thì một lần có mặt A102 17:39→17:50 — camera thấy mặt cách quãng 2–6 phút
 * vì người ngẩng lên/quay đi — bị xé thành 4 phiên rời.
 *
 * Hai mục đích khác nhau ⇒ hai ngưỡng khác nhau:
 *   ivss (họp):    120s — mịn.
 *   journey (ngày): 600s — thô. Vắng mặt camera 5–10 phút vẫn là "đang ở đó";
 *                   chỉ >10 phút mới coi là đã rời.
 *
 * ⚠ Đổi số ở đây KHÔNG ảnh hưởng ivss và ngược lại — đó là mục đích của việc tách key.
 */
const DEFAULT_EARLY_CHECKIN_MINUTES = 15;
const ATTENDANCE_LABELS: Record<string, string> = {
  present: 'Có mặt',
  late: 'Đi trễ',
  left_early: 'Về sớm',
};
const JOURNEY_GAP_CONFIG_KEY = 'campus.journey.gap_threshold_seconds';
const DEFAULT_GAP_SECONDS = 600;

/** "45 giây" / "9 phút" / "1 giờ 5 phút" — bản tiếng Việt cho `detail`.
 *
 * KHÔNG tái dùng `durationHuman()` của ivss-presence-report.service.ts: hàm đó `private`
 * và format kiểu "9m 00s" (dành cho bảng PDF), không phải câu người đọc. Không sửa file kia.
 */
const durationHuman = (ms: number): string => {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  if (totalSec < 60) return `${totalSec} giây`;
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  if (h === 0) return `${m} phút`;
  return m === 0 ? `${h} giờ` : `${h} giờ ${m} phút`;
};
/**
 * Múi giờ nghiệp vụ. Trùng giá trị với hằng cùng tên trong
 * ivss-room-access-log.service.ts — bản đó là `const` private không export được,
 * nên khai lại tại đây thay vì sửa file module khác. Đổi thì phải đổi CẢ HAI.
 */
const BUSINESS_TIMEZONE = 'Asia/Ho_Chi_Minh';

/**
 * Biên ngày [00:00, 24:00) GIỜ VIỆT NAM cho cột `<col>`.
 *
 * ⚠ `::timestamp` BẮT BUỘC. Thiếu nó, Postgres ép `date` → `timestamptz` trước, khiến
 * `AT TIME ZONE` chạy CHIỀU NGƯỢC và trả `timestamp without time zone` ⇒ biên lệch +7h
 * SAI HƯỚNG (đã đo bằng psql khi làm ivss-room-access-log). RDS chạy UTC nên bắt buộc ép.
 */
const vnDayBounds = (col: string) => `
          AND ${col} >= ($2::date::timestamp AT TIME ZONE '${BUSINESS_TIMEZONE}')
          AND ${col} <  (($2::date + interval '1 day')::timestamp AT TIME ZONE '${BUSINESS_TIMEZONE}')`;

/**
 * UserJourneyService (UJN-001) — hành trình khuôn viên của 1 người trong 1 ngày.
 *
 * Ghép 3 KIỂU nguồn (KHÔNG phải 3 camera), cùng lượt quét ở máy điểm danh (`attendance_events`):
 *   1. `gate_access_logs`        — xe qua cổng (chỉ log CÓ user_id: hành trình theo NGƯỜI)
 *   2. `iot_device_events`       — có mặt phòng họp qua face (ivss_face_event), GỘP PHIÊN
 *   3. `zone_presence_events`    — hiện diện khu vực, GOM MỌI ZONE của user
 *
 * V2 — nguồn 2 KHÔNG liệt kê raw event nữa: 14 event thô (5 enter + 1 leave + 8 seen) của
 * một người ở A102 trong 17:39–17:50 từng đẻ ra 14 dòng, trong đó 8 dòng "không rõ phòng"
 * là rác. Nay lọc event thiếu roomId rồi gộp theo (phòng + khoảng cách thời gian)
 * ⇒ 1 dòng "Có mặt A102 (11 phút)". Nguồn 1 và 3 GIỮ NGUYÊN từng lượt — xem
 * {@link UserJourneyService.groupFaceSessions} để biết vì sao chỉ face mới gộp.
 *
 * ⭐ Nguồn 3 KHÔNG hard-code zone/cam: lọc theo `user_id`, lấy mọi `zone_id`. Lắp thêm
 * camera zone mới ⇒ chỉ khác `zone_id`, cùng bảng ⇒ endpoint TỰ có, không phải sửa code.
 *
 * READ-ONLY với dữ liệu hành trình (ngoại lệ duy nhất: ghi audit_logs khi xem hộ người khác). Không đụng webhook/ingest/writeGateLog/writeAppearEvent.
 * SEC-03: bind $1/$2 (tên timezone là hằng nội bộ, không phải input người dùng).
 */
@Injectable()
export class UserJourneyService {
  private readonly logger = new Logger(UserJourneyService.name);

  constructor(private readonly dataSource: DataSource) {}

  /** Role được xem hành trình của MỌI người; role khác (MANAGER…) chỉ trong phạm vi phòng ban. */
  private static readonly FULL_SCOPE_ROLES = [
    'SYSTEM_ADMIN',
    'ADMIN',
    'BUSINESS_ADMIN',
  ];

  /**
   * Quyền riêng tư khi xem hành trình người KHÁC (route admin):
   * - SYSTEM_ADMIN / BUSINESS_ADMIN: xem mọi người.
   * - Còn lại (MANAGER): chỉ người cùng phòng ban hoặc cấp dưới trực tiếp; ngoài phạm vi ⇒ 403.
   * Mọi lượt xem hộ người khác đều ghi audit_logs (best-effort, lỗi ghi không chặn đọc).
   */
  async authorizeView(
    callerId: string,
    targetUserId: string,
    date?: string,
  ): Promise<void> {
    if (callerId !== targetUserId) {
      const roleRows = (await this.dataSource.query(
        `SELECT r.role_code FROM user_roles ur JOIN roles r ON r.id = ur.role_id
          WHERE ur.user_id = $1 AND ur.is_active = true AND r.is_active = true`,
        [callerId],
      )) as Array<{ role_code: string }>;
      const fullScope = roleRows.some((r) =>
        UserJourneyService.FULL_SCOPE_ROLES.includes(r.role_code),
      );
      if (!fullScope) {
        const scoped = (await this.dataSource.query(
          `SELECT 1 FROM users t JOIN users c ON c.id = $1
            WHERE t.id = $2 AND t.deleted_at IS NULL
              AND (t.direct_manager_id = c.id
                   OR (c.department_id IS NOT NULL AND t.department_id = c.department_id))`,
          [callerId, targetUserId],
        )) as unknown[];
        if (scoped.length === 0) {
          throw new ForbiddenException(
            'Bạn chỉ được xem hành trình của nhân viên thuộc phòng ban mình.',
          );
        }
      }
    }

    try {
      await this.dataSource.manager.insert(AuditLogEntity, {
        userId: callerId,
        actionType: 'user_journey.view',
        entityType: 'user',
        entityId: targetUserId,
        severity: AuditLogSeverity.INFO,
        metadataJson: { date: date ?? 'today' },
      });
    } catch (err) {
      this.logger.warn(
        `Không ghi được audit user_journey.view: ${(err as Error).message}`,
      );
    }
  }

  /** YYYY-MM-DD hôm nay THEO GIỜ VN — không phụ thuộc timezone tiến trình (EC2 chạy UTC). */
  private todayStr(): string {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: BUSINESS_TIMEZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  }

  private toIso(v: Date | string): string {
    return new Date(v).toISOString();
  }

  /**
   * Ngưỡng tách phiên: `system_configs[campus.journey.gap_threshold_seconds]` — key RIÊNG
   * của journey, xem {@link JOURNEY_GAP_CONFIG_KEY}. TUYỆT ĐỐI không đọc key của ivss.
   *
   * Best-effort — bảng/hàng thiếu hoặc giá trị rác đều rơi về {@link DEFAULT_GAP_SECONDS},
   * KHÔNG làm hỏng cả timeline chỉ vì đọc config lỗi.
   *
   * TODO(nợ): cả hai key ngưỡng (`ivss.presence.*` và `campus.journey.*`) nên được seed
   * bằng migration để không mất khi reset DB — cùng cụm nợ với channel maps.
   */
  private async getGapThresholdSeconds(): Promise<number> {
    try {
      const rows: ConfigRow[] = await this.dataSource.manager.query(
        `SELECT config_value FROM system_configs
          WHERE config_key = $1 AND is_active = true
          LIMIT 1`,
        [JOURNEY_GAP_CONFIG_KEY],
      );
      const raw = rows[0]?.config_value;
      if (raw != null) {
        const n = parseInt(raw, 10);
        if (Number.isInteger(n) && n > 0) return n;
      }
    } catch (e) {
      this.logger.warn(
        `read gap_threshold failed: ${e instanceof Error ? e.message : 'unknown'}`,
      );
    }
    return DEFAULT_GAP_SECONDS;
  }

  /** Cửa sổ vào sớm của điểm danh họp — cùng key với job đối soát điểm danh. */
  private async getEarlyCheckinMinutes(): Promise<number> {
    try {
      const rows: ConfigRow[] = await this.dataSource.manager.query(
        `SELECT config_value FROM system_configs
          WHERE config_key = 'attendance.early_checkin_minutes' AND is_active = true
          LIMIT 1`,
      );
      const n = Number(rows[0]?.config_value);
      if (
        rows[0]?.config_value != null &&
        Number.isFinite(n) &&
        n >= 0 &&
        n <= 120
      ) {
        return Math.floor(n);
      }
    } catch {
      // mặc định
    }
    return DEFAULT_EARLY_CHECKIN_MINUTES;
  }

  /**
   * V2 — GỘP PHIÊN CÓ MẶT cho nguồn 2 (face).
   *
   * Vì sao chỉ face mới gộp: camera bắn liên tục khi người ĐỨNG YÊN trong phòng, nên raw
   * event là "người vẫn ở đó" chứ không phải "vừa xảy ra chuyện gì". Gate (vào cổng lúc X)
   * và zone (appear/disappear) là sự kiện RỜI RẠC ⇒ giữ nguyên từng lượt, KHÔNG gộp.
   *
   * Quy tắc tách: đổi phòng, HOẶC khoảng cách tới event trước > `gapSeconds`.
   * Đúng bằng ngưỡng thì vẫn CÙNG phiên (dùng `>`, không `>=`).
   *
   * @param rows đã ORDER BY event_time ASC và đã lọc room_key NOT NULL ở tầng SQL.
   */
  private groupFaceSessions(
    rows: MeetingRow[],
    gapSeconds: number,
  ): UserJourneyEventDto[] {
    const gapMs = gapSeconds * 1000;
    const sessions: Array<{
      roomKey: string;
      roomName: string | null;
      meetingId: string | null;
      meetingTitle: string | null;
      attendanceStatus: string | null;
      /** id của event ĐẦU TIÊN trong phiên — đại diện ảnh (mirror cách occurrences chọn entry, KHÔNG đổi khi gộp thêm event). */
      sourceEventId: string;
      deviceId: string | null;
      startMs: number;
      endMs: number;
      count: number;
      sightings: Array<{ eventId: string; time: string }>;
    }> = [];

    for (const r of rows) {
      // Tầng SQL đã lọc, chặn thêm ở đây để không bao giờ gộp nhầm mọi event
      // "không rõ phòng" thành một phiên giả mang khoá null.
      if (!r.room_key) continue;
      const ms = new Date(r.event_time).getTime();
      const cur = sessions[sessions.length - 1];
      const sighting = { eventId: r.id, time: new Date(ms).toISOString() };
      // Khoá phiên = phòng + cuộc họp: 2 cuộc họp nối tiếp cùng phòng là 2 dòng riêng.
      if (
        cur &&
        cur.roomKey === r.room_key &&
        cur.meetingId === (r.meeting_id ?? null) &&
        ms - cur.endMs <= gapMs
      ) {
        cur.endMs = ms;
        cur.count += 1;
        cur.sightings.push(sighting);
        // Tên phòng / meeting có thể null ở event đầu (JOIN trượt, payload thiếu) —
        // lấy giá trị non-null ĐẦU TIÊN gặp được trong phiên.
        cur.roomName ??= r.room_name ?? null;
        cur.meetingTitle ??= r.meeting_title ?? null;
        // sourceEventId KHÔNG đổi — giữ nguyên id của event đầu phiên.
        continue;
      }
      sessions.push({
        roomKey: r.room_key,
        roomName: r.room_name ?? null,
        meetingId: r.meeting_id ?? null,
        meetingTitle: r.meeting_title ?? null,
        attendanceStatus: r.attendance_status ?? null,
        sourceEventId: r.id,
        deviceId: r.device_id ?? null,
        startMs: ms,
        endMs: ms,
        count: 1,
        sightings: [sighting],
      });
    }

    return sessions.map((s) => {
      const durationMs = s.endMs - s.startMs;
      const room = s.roomName ?? 'phòng không rõ';
      const status = ATTENDANCE_LABELS[s.attendanceStatus ?? ''] ?? null;
      const detail = s.meetingTitle
        ? `Họp "${s.meetingTitle}" tại ${room}${status ? ` — ${status}` : ''} (${durationHuman(durationMs)})`
        : `Có mặt ${room} (${durationHuman(durationMs)})`;
      return {
        time: new Date(s.startMs).toISOString(),
        endTime: new Date(s.endMs).toISOString(),
        type: 'meeting' as const,
        // 'session' — KHÔNG phải enter/leave lẻ. FE dựa vào đây để render dạng khoảng.
        direction: 'session',
        detail,
        zoneName: null,
        plateNumber: null,
        roomName: s.roomName,
        meetingId: s.meetingId,
        meetingTitle: s.meetingTitle,
        sourceEventId: s.sourceEventId,
        deviceId: s.deviceId,
        durationMs,
        eventCount: s.count,
        sightings: s.sightings,
      };
    });
  }

  /** Quét ở máy điểm danh: mốc thời gian, không phải khoảng có mặt. Quét lại trong vài phút gộp một dòng. */
  private groupKioskScans(
    rows: KioskRow[],
    gapSeconds: number,
  ): UserJourneyEventDto[] {
    const out: UserJourneyEventDto[] = [];
    let lastMs = 0;
    for (const r of rows) {
      const ms = new Date(r.event_time).getTime();
      const cur = out[out.length - 1];
      const same =
        cur?.meetingId === r.meeting_id && cur?.deviceName === r.kiosk_name;
      if (same && ms - lastMs <= gapSeconds * 1000) {
        cur.eventCount! += 1;
        cur.sourceEventId ??= r.id;
      } else {
        const status = ATTENDANCE_LABELS[r.attendance_status ?? ''];
        out.push({
          time: this.toIso(r.event_time),
          type: 'meeting',
          source: 'kiosk',
          direction: 'session',
          detail: `Điểm danh họp "${r.meeting_title}" tại ${r.room_name ?? 'phòng không rõ'}${status ? ` — ${status}` : ''}`,
          zoneName: null,
          plateNumber: null,
          roomName: r.room_name,
          meetingId: r.meeting_id,
          meetingTitle: r.meeting_title,
          sourceEventId: r.id,
          deviceId: null,
          deviceName: r.kiosk_name,
          eventCount: 1,
        });
      }
      lastMs = ms;
    }
    return out;
  }

  async getUserJourney(
    userId: string,
    date?: string,
  ): Promise<UserJourneyResponseDto> {
    const day = date ?? this.todayStr();
    const params = [userId, day];

    // ── Tên người (1 query, không chặn nếu user đã xóa mềm) ──
    const users: UserRow[] = await this.dataSource.manager.query(
      `SELECT full_name FROM users WHERE id = $1 LIMIT 1`,
      [userId],
    );

    // ── Nguồn 1: xe qua cổng ──
    // sourceEventId = g.event_id (FK trực tiếp → iot_device_events.id, có sẵn ở schema —
    // xem recon 2026-08-09) — FE dùng để hiện ảnh, mirror ThumbnailImage/EventSnapshotModal.
    const gateRows: GateRow[] = await this.dataSource.manager.query(
      `SELECT g.access_time, g.direction, g.plate_number, z.zone_name,
              g.event_id AS source_event_id, g.device_id
         FROM gate_access_logs g
         LEFT JOIN zones z ON z.id = g.zone_id AND z.deleted_at IS NULL
        WHERE g.user_id = $1${vnDayBounds('g.access_time')}
        ORDER BY g.access_time ASC`,
      params,
    );

    // ── Nguồn 2: check-in/out phòng họp qua face ──
    // room_name lấy qua e.room_id, fallback payload_json->>'roomId' (UC5 ghi top-level).
    //
    // V2 — LỌC RÁC: chỉ nhận event ĐÃ RESOLVE được phòng. Camera bắn liên tục
    // `direction='seen'` không kèm roomId ("vào phòng không rõ") — đó là nhiễu, bỏ hẳn.
    // Event CÓ roomId nhưng direction='seen' thì GIỮ: người vẫn đang trong phòng, nó là
    // bằng chứng kéo dài phiên.
    //
    // V4 (2026-12-18) — camera "phòng họp" thực tế đặt ở HÀNH LANG trước cửa: đi ngang không
    // phải là họp. Chỉ giữ lượt thấy thuộc một cuộc họp mà người này ĐÃ ĐƯỢC ĐIỂM DANH
    // (attendance_records ≠ absent/invalidated), cùng quy tắc gán cuộc họp của job
    // MeetingAttendanceReconcileService: [start − vào sớm, end], ưu tiên cuộc họp đang diễn ra.
    const meetingRows: MeetingRow[] = await this.dataSource.manager.query(
      `SELECT e.id,
              e.event_time,
              e.device_id,
              e.payload_json->>'direction' AS direction,
              COALESCE(e.room_id, NULLIF(e.payload_json->>'roomId','')::uuid)::text AS room_key,
              r.room_name,
              mt.id::text AS meeting_id,
              mt.title AS meeting_title,
              mt.attendance_status
         FROM iot_device_events e
         JOIN LATERAL (
              SELECT m.id, m.title, a.attendance_status
                FROM meetings m
                JOIN attendance_records a
                  ON a.meeting_id = m.id AND a.user_id::text = $1
                 AND a.attendance_status NOT IN ('absent', 'invalidated')
               WHERE m.room_id = COALESCE(e.room_id, NULLIF(e.payload_json->>'roomId','')::uuid)
                 AND m.deleted_at IS NULL AND m.status <> 'cancelled'
                 AND e.event_time BETWEEN m.start_time - ($4 * interval '1 minute')
                                      AND COALESCE(m.actual_end_time, m.end_time)
               ORDER BY CASE WHEN e.event_time >= m.start_time THEN 0 ELSE 1 END, m.start_time
               LIMIT 1) mt ON true
         LEFT JOIN rooms r
                ON r.id = COALESCE(e.room_id, NULLIF(e.payload_json->>'roomId','')::uuid)
               AND r.deleted_at IS NULL
        WHERE e.event_type = $3
          AND e.payload_json->>'userId' = $1
          AND COALESCE(e.room_id, NULLIF(e.payload_json->>'roomId','')::uuid) IS NOT NULL${vnDayBounds('e.event_time')}
        ORDER BY e.event_time ASC`,
      [...params, FACE_EVENT_TYPE, await this.getEarlyCheckinMinutes()],
    );

    // ── Nguồn 3: hiện diện khu vực — MỌI zone của user (không lọc zone cụ thể) ──
    // [FIX 2026-08-18] Thêm metadata_json->>'sourceEventId' — FK sẵn có tới iot_device_events
    // (ghi bởi writeAppearEvent(), xem ZoneRow.source_event_id) để FE hiện ảnh snapshot cho
    // dòng zone, mirror ĐÚNG cách gate/meeting đã làm (source_event_id). KHÔNG đổi gì khác ở
    // đây — KHÔNG đụng writeAppearEvent()/bridge/DeviceEventSnapshotService.
    const zoneRows: ZoneRow[] = await this.dataSource.manager.query(
      `SELECT p.event_time, p.event_type, z.zone_name,
              p.metadata_json->>'sourceEventId' AS source_event_id, p.device_id
         FROM zone_presence_events p
         LEFT JOIN zones z ON z.id = p.zone_id AND z.deleted_at IS NULL
        WHERE p.user_id = $1${vnDayBounds('p.event_time')}
          -- Dòng có sourceEventId mà sự kiện gốc đã bị xoá (HGVision đổi danh tính cùng đối tượng
          -- ⇒ sự kiện cũ bị thay) là bản trùng mồ côi: không tra được camera/ảnh ⇒ bỏ.
          AND (p.metadata_json->>'sourceEventId' IS NULL
               OR p.metadata_json->>'sourceEventId' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               OR EXISTS (SELECT 1 FROM iot_device_events se
                           WHERE se.id = CASE WHEN p.metadata_json->>'sourceEventId' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                                              THEN (p.metadata_json->>'sourceEventId')::uuid END))
        ORDER BY p.event_time ASC`,
      params,
    );

    // ── Máy điểm danh: chỉ khi điểm danh còn hiệu lực, cùng điều kiện với nguồn 2 ──
    const kioskRows: KioskRow[] = await this.dataSource.manager.query(
      `SELECT s.id, ae.event_time, r.room_name, m.id::text AS meeting_id, m.title AS meeting_title,
              a.attendance_status, k.name AS kiosk_name
         FROM attendance_events ae
         JOIN meetings m ON m.id = ae.meeting_id AND m.deleted_at IS NULL AND m.status <> 'cancelled'
         JOIN attendance_records a ON a.id = ae.attendance_record_id
              AND a.attendance_status NOT IN ('absent', 'invalidated')
         LEFT JOIN rooms r ON r.id = ae.room_id AND r.deleted_at IS NULL
         LEFT JOIN attendance_kiosks k ON k.id::text = ae.metadata_json->>'kioskId'
         LEFT JOIN attendance_kiosk_scans s
                ON s.kiosk_id = k.id AND s.scanned_at = ae.event_time AND s.user_id = ae.user_id
               AND s.meeting_id = ae.meeting_id AND s.media_file_id IS NOT NULL
        WHERE ae.source_type = 'kiosk' AND ae.user_id = $1${vnDayBounds('ae.event_time')}
        ORDER BY ae.event_time ASC`,
      params,
    );

    const gateEvents: UserJourneyEventDto[] = gateRows.map((r) => {
      const plate = r.plate_number ?? 'không rõ biển';
      const zone = r.zone_name ?? 'cổng không rõ';
      const verb = r.direction === 'leave' ? 'rời' : 'vào';
      return {
        time: this.toIso(r.access_time),
        type: 'gate',
        direction: r.direction ?? null,
        detail: `Xe ${plate} ${verb} ${zone}`,
        zoneName: r.zone_name ?? null,
        plateNumber: r.plate_number ?? null,
        roomName: null,
        meetingId: null,
        sourceEventId: r.source_event_id ?? null,
        deviceId: r.device_id ?? null,
      };
    });

    const gapSeconds = await this.getGapThresholdSeconds();
    const meetingEvents = [
      ...this.groupFaceSessions(meetingRows, gapSeconds),
      ...this.groupKioskScans(kioskRows, gapSeconds),
    ];

    // Camera phòng cũng thuộc một khu vực: lượt đã nằm trong cuộc họp thì không lặp thành dòng khu vực.
    const inMeeting = new Set(meetingRows.map((r) => r.id));
    const zoneOnly = zoneRows.filter(
      (r) => !r.source_event_id || !inMeeting.has(r.source_event_id),
    );
    const zoneEvents: UserJourneyEventDto[] = zoneOnly.map((r) => {
      const zone = r.zone_name ?? 'khu vực không rõ';
      const verb = r.event_type === 'disappear' ? 'rời' : 'xuất hiện tại';
      return {
        time: this.toIso(r.event_time),
        type: 'zone',
        direction: r.event_type ?? null,
        detail: `Camera khu vực: ${verb} ${zone}`,
        zoneName: r.zone_name ?? null,
        plateNumber: null,
        roomName: null,
        meetingId: null,
        // [FIX 2026-08-18] Nợ kỹ thuật từ fix 2026-08-09 (commit 6b670f3, chỉ scope
        // gate+meeting) — giờ đọc thật từ metadata_json.sourceEventId (xem ZoneRow),
        // mirror đúng cách gate/meeting đã làm. null-safe: thiếu trong metadata (dữ liệu
        // cũ/edge case) → giữ null, KHÔNG throw, FE tự ẩn thumbnail (ThumbnailImage đã xử
        // lý null từ trước, không cần đổi FE).
        sourceEventId: r.source_event_id ?? null,
        deviceId: r.device_id ?? null,
      };
    });

    // Gộp 3 nguồn → sort THEO THỜI GIAN TĂNG DẦN (so chuỗi ISO UTC là đủ, cùng định dạng).
    const events = [...gateEvents, ...meetingEvents, ...zoneEvents].sort(
      (a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0),
    );

    await this.attachCameraInfo(events);

    return {
      userId,
      fullName: users[0]?.full_name ?? null,
      date: day,
      events,
      gateCount: gateEvents.length,
      // V2: số PHIÊN có mặt, không phải số raw face event (raw đã gộp + lọc rác).
      meetingCount: meetingEvents.length,
      zoneCount: zoneEvents.length,
    };
  }

  /**
   * Họp 20/10 — mọi log camera phải cho biết camera nào, thuộc nhóm nào. Gắn deviceCode/deviceName/
   * groupNames bằng MỘT query gộp cho cả ngày. Best-effort: lỗi tra cứu không làm hỏng hành trình.
   */
  private async attachCameraInfo(events: UserJourneyEventDto[]): Promise<void> {
    await this.attachDeviceInfo(events);
    // HGVision đi qua 1 thiết bị cầu nối (IVSS-BRIDGE) ⇒ tên thiết bị không cho biết camera nào.
    // Tra camera thật từ payload sự kiện gốc (cameraName/channelId) → iot_devices ⇒ TÊN ĐÃ ĐẶT.
    const srcIds = [
      ...new Set(
        events.map((e) => e.sourceEventId).filter((id): id is string => !!id),
      ),
    ];
    if (srcIds.length === 0) return;
    try {
      const rows = (await this.dataSource.manager.query(
        `SELECT e.id, ${realCameraSelect('rc', 'dv')},
                (SELECT array_agg(cg.group_name ORDER BY cg.group_name)
                   FROM camera_group_members m JOIN camera_groups cg ON cg.id = m.group_id
                  WHERE m.device_id = rc.id) AS group_names
           FROM iot_device_events e
           LEFT JOIN iot_devices dv ON dv.id = e.device_id${realCameraJoin('rc', 'e.payload_json', 'dv')}
          WHERE e.id = ANY($1::uuid[]) AND rcn.camera_name IS NOT NULL`,
        [srcIds],
      )) as Array<{
        id: string;
        device_id: string | null;
        device_code: string | null;
        device_name: string | null;
        group_names: string[] | null;
      }>;
      const byId = new Map(rows.map((r) => [r.id, r]));
      for (const e of events) {
        const r = e.sourceEventId ? byId.get(e.sourceEventId) : undefined;
        if (!r?.device_name) continue;
        e.deviceName = r.device_name;
        e.deviceCode = r.device_code;
        if (r.device_id) e.deviceId = r.device_id;
        if (r.group_names?.length) e.groupNames = r.group_names;
      }
    } catch (err) {
      this.logger.warn(
        `Không tra được tên camera HGVision cho hành trình: ${(err as Error).message}`,
      );
    }
  }

  private async attachDeviceInfo(events: UserJourneyEventDto[]): Promise<void> {
    const ids = [
      ...new Set(
        events.map((e) => e.deviceId).filter((id): id is string => !!id),
      ),
    ];
    if (ids.length === 0) return;
    try {
      const rows = (await this.dataSource.manager.query(
        `SELECT d.id, d.device_code, d.device_name,
                (SELECT array_agg(cg.group_name ORDER BY cg.group_name)
                   FROM camera_group_members m JOIN camera_groups cg ON cg.id = m.group_id
                  WHERE m.device_id = d.id) AS group_names
           FROM iot_devices d WHERE d.id = ANY($1::uuid[])`,
        [ids],
      )) as Array<{
        id: string;
        device_code: string | null;
        device_name: string | null;
        group_names: string[] | null;
      }>;
      const byId = new Map(rows.map((r) => [r.id, r]));
      for (const e of events) {
        const d = e.deviceId ? byId.get(e.deviceId) : undefined;
        if (!d) continue;
        e.deviceCode = d.device_code;
        e.deviceName = d.device_name;
        e.groupNames = d.group_names ?? [];
      }
    } catch (err) {
      this.logger.warn(
        `Không tra được thông tin camera cho hành trình: ${(err as Error).message}`,
      );
    }
  }

  /**
   * Hành trình theo KHOẢNG ngày [from, to] (tính cả 2 đầu, giờ VN) — tái dùng nguyên
   * {@link getUserJourney} cho từng ngày rồi ghép, để gộp phiên/biên ngày giữ đúng như bản 1 ngày.
   * Chạy tuần tự từng ngày (tối đa 31) để không chiếm hết connection pool.
   */
  async getUserJourneyRange(
    userId: string,
    from: string,
    to: string,
  ): Promise<UserJourneyResponseDto> {
    const start = Date.parse(`${from}T00:00:00Z`);
    const end = Date.parse(`${to}T00:00:00Z`);
    if (Number.isNaN(start) || Number.isNaN(end)) {
      throw new BadRequestException('Ngày không hợp lệ');
    }
    if (end < start) {
      throw new BadRequestException(
        'Ngày kết thúc phải sau hoặc bằng ngày bắt đầu',
      );
    }
    const dayCount = Math.round((end - start) / DAY_MS) + 1;
    if (dayCount > MAX_RANGE_DAYS) {
      throw new BadRequestException(
        `Khoảng ngày tối đa ${MAX_RANGE_DAYS} ngày`,
      );
    }

    const result: UserJourneyResponseDto = {
      userId,
      fullName: null,
      date: from,
      to,
      events: [],
      gateCount: 0,
      meetingCount: 0,
      zoneCount: 0,
    };
    for (let i = 0; i < dayCount; i++) {
      const day = new Date(start + i * DAY_MS).toISOString().slice(0, 10);
      const dayJourney = await this.getUserJourney(userId, day);
      result.fullName ??= dayJourney.fullName;
      result.events.push(...dayJourney.events);
      result.gateCount += dayJourney.gateCount;
      result.meetingCount += dayJourney.meetingCount;
      result.zoneCount += dayJourney.zoneCount;
    }
    return result;
  }
}
