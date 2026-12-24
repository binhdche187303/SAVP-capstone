import { hostNameOf, VPDT_SYSTEM_USER_CODE } from '../../common/utils/vpdt-host.util.js';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { getAttendanceLateGraceMinutes } from '../attendance/utils/get-late-grace-minutes.util.js';
import { realignAttendance } from '../attendance/utils/realign-attendance.util.js';
import { VpdtApiClient } from './vpdt-api.client.js';
import { mapVpdtEvent, organizerKeyOf, roomKeyOf, type VpdtMappedEvent } from './vpdt-sync.mapper.js';

export const VPDT_API_CLIENT = 'VPDT_API_CLIENT';
export const VPDT_SOURCE = 'VPDT';
/** Cửa sổ mặc định: hôm nay −7 → +14 ngày. */
export const VPDT_DAYS_BACK = 7;
export const VPDT_DAYS_AHEAD = 14;
export const VPDT_MAX_RANGE_DAYS = 62;

export interface VpdtSyncResult {
  trigger: 'manual' | 'schedule';
  from: string;
  to: string;
  startedAt: string;
  finishedAt: string | null;
  status: 'running' | 'succeeded' | 'partial' | 'failed';
  fetched: number;
  created: number;
  updated: number;
  cancelled: number;
  skipped: number;
  participantsAdded: number;
  participantsRemoved: number;
  /** Mã CB có trong VPĐT nhưng chưa có user SAVP. */
  missingCodes: string[];
  /** Địa điểm không khớp phòng SAVP. */
  unmatchedLocations: string[];
  errors: string[];
}

/** yyyy-MM-dd theo giờ VN. */
export function vnDateOf(d: Date): string {
  return new Date(d.getTime() + 7 * 3600 * 1000).toISOString().slice(0, 10);
}

function addDays(ymd: string, n: number): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function defaultWindow(now = new Date()): { from: string; to: string } {
  const today = vnDateOf(now);
  return { from: addDays(today, -VPDT_DAYS_BACK), to: addDays(today, VPDT_DAYS_AHEAD) };
}

@Injectable()
export class VpdtSyncService {
  private readonly logger = new Logger(VpdtSyncService.name);
  private running: VpdtSyncResult | null = null;
  /** 20 lượt gần nhất (mới nhất trước). */
  readonly history: VpdtSyncResult[] = [];

  constructor(
    private readonly dataSource: DataSource,
    @Inject(VPDT_API_CLIENT) private readonly client: VpdtApiClient,
    private readonly config: ConfigService,
  ) {}

  get configured(): boolean {
    return this.client.configured;
  }

  get current(): VpdtSyncResult | null {
    return this.running;
  }

  /** Kiểm tra tham số + chống chạy chồng (ném 400/409 đồng bộ), rồi chạy. */
  async run(
    opts: { from?: string; to?: string; trigger: 'manual' | 'schedule' },
  ): Promise<VpdtSyncResult> {
    if (this.running) {
      throw new ConflictException({ message: 'Đang có lượt đồng bộ VPĐT khác', error: 'VPDT_SYNC_RUNNING' });
    }
    const win = defaultWindow();
    const from = opts.from ?? win.from;
    const to = opts.to ?? win.to;
    const re = /^\d{4}-\d{2}-\d{2}$/;
    if (!re.test(from) || !re.test(to) || to <= from) {
      throw new BadRequestException({ message: 'from/to phải dạng yyyy-MM-dd và to > from', error: 'INVALID_RANGE' });
    }
    const days = (Date.parse(to) - Date.parse(from)) / 86400000;
    if (days > VPDT_MAX_RANGE_DAYS) {
      throw new BadRequestException({ message: `Tối đa ${VPDT_MAX_RANGE_DAYS} ngày mỗi lượt`, error: 'RANGE_TOO_LONG' });
    }

    const r: VpdtSyncResult = {
      trigger: opts.trigger, from, to,
      startedAt: new Date().toISOString(), finishedAt: null, status: 'running',
      fetched: 0, created: 0, updated: 0, cancelled: 0, skipped: 0,
      participantsAdded: 0, participantsRemoved: 0,
      missingCodes: [], unmatchedLocations: [], errors: [],
    };
    this.running = r;
    try {
      await this.execute(r);
      r.status = r.errors.length ? (r.created + r.updated > 0 ? 'partial' : 'failed') : 'succeeded';
    } catch (e) {
      r.errors.push((e as Error).message);
      r.status = 'failed';
    } finally {
      r.finishedAt = new Date().toISOString();
      this.running = null;
      this.history.unshift(r);
      this.history.length = Math.min(this.history.length, 20);
      this.logger.log(
        `VPĐT sync ${r.from}→${r.to} [${r.status}] fetched=${r.fetched} created=${r.created} updated=${r.updated} ` +
          `cancelled=${r.cancelled} +${r.participantsAdded}/-${r.participantsRemoved} missing=${r.missingCodes.length}`,
      );
      if (r.errors.length) this.logger.warn(`VPĐT sync lỗi: ${r.errors.slice(0, 5).join(' | ')}`);
    }
    return r;
  }

  private async execute(r: VpdtSyncResult): Promise<void> {
    // `to` của VPĐT tính cả ngày cuối? — lấy thêm 1 ngày cho chắc, phạm vi huỷ cũng tính theo đó.
    const raw = await this.client.lichCoQuan(r.from, addDays(r.to, 1));
    r.fetched = raw.length;

    const [sys] = await this.dataSource.query(
      `SELECT id FROM users WHERE employee_code = $1 AND deleted_at IS NULL LIMIT 1`,
      [VPDT_SYSTEM_USER_CODE],
    );
    if (!sys) throw new Error(`Thiếu user hệ thống ${VPDT_SYSTEM_USER_CODE} (chạy migration)`);

    const rooms: Array<{ id: string; room_code: string; room_name: string }> = await this.dataSource.query(
      `SELECT id, room_code, room_name FROM rooms WHERE deleted_at IS NULL`,
    );
    const roomByKey = new Map<string, string>();
    for (const rm of rooms) {
      for (const k of [roomKeyOf(rm.room_code), roomKeyOf(rm.room_name)]) {
        if (k && !roomByKey.has(k)) roomByKey.set(k, rm.id);
      }
    }

    const mapped: VpdtMappedEvent[] = [];
    for (const e of raw) {
      const m = mapVpdtEvent(e);
      if (m) mapped.push(m);
      else r.skipped++;
    }

    const allCodes = [
      ...new Set(mapped.flatMap((m) => [...m.staffCodes, ...(m.secretaryCodes ?? [])])),
    ];
    const userByCode = await this.resolveUsers(allCodes);
    r.missingCodes = allCodes.filter((c) => !userByCode.has(c)).sort();
    const orgByKey = await this.resolveOrganizers(mapped.map((m) => organizerKeyOf(m.organizerName)));
    const needAll = mapped.some((m) => m.attendeeScope === 'ALL');
    const allStaff = needAll ? await this.allActiveStaffIds() : [];

    const unmatched = new Set<string>();
    for (const m of mapped) {
      try {
        const roomId = m.roomKey ? (roomByKey.get(m.roomKey) ?? null) : null;
        if (m.location && !roomId) unmatched.add(m.location);
        const desired =
          m.attendeeScope === 'ALL'
            ? allStaff
            : m.staffCodes.map((c) => userByCode.get(c)).filter((x): x is string => !!x);
        const orgKey = organizerKeyOf(m.organizerName);
        const organizerId = (orgKey && orgByKey.get(orgKey)) || sys.id;
        // Một cuộc họp có thể có nhiều thư ký. undefined = API không trả trường này, giữ nguyên.
        const secretaryIds = m.secretaryCodes
          ?.map((c) => userByCode.get(c))
          .filter((x): x is string => !!x);
        await this.upsertEvent(m, roomId, organizerId, [...new Set(desired)], r, secretaryIds);
      } catch (e) {
        r.errors.push(`EventId ${m.eventId}: ${(e as Error).message}`);
      }
    }
    r.unmatchedLocations = [...unmatched].sort();

    // Lịch VPĐT trong cửa sổ không còn trong API ⇒ huỷ (VPĐT đã lọc lịch huỷ khỏi API).
    const res = await this.dataSource.query(
      `UPDATE meetings SET status = 'cancelled', cancellation_reason = 'Không còn trên VPĐT',
              external_synced_at = now(), updated_at = now()
        WHERE external_source = $1 AND deleted_at IS NULL AND status <> 'cancelled'
          AND start_time >= $2 AND start_time < $3
          AND NOT (external_event_id = ANY($4::bigint[]))
       RETURNING id`,
      [
        VPDT_SOURCE,
        new Date(`${r.from}T00:00:00+07:00`),
        new Date(`${addDays(r.to, 1)}T00:00:00+07:00`),
        mapped.map((m) => m.eventId),
      ],
    );
    r.cancelled += (Array.isArray(res[0]) ? res[0] : res).length;
  }

  /** Mã CB → users.id (mã chính hoặc mã phụ đã gộp trong uel_code_aliases). */
  private async resolveUsers(codes: string[]): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    if (!codes.length) return map;
    const rows: Array<{ code: string; id: string }> = await this.dataSource.query(
      `SELECT c.code, COALESCE(
                (SELECT u.id FROM users u WHERE u.employee_code = c.code AND u.deleted_at IS NULL LIMIT 1),
                (SELECT a.user_id FROM uel_code_aliases a JOIN users au ON au.id = a.user_id AND au.deleted_at IS NULL
                  WHERE a.kind = 'staff' AND a.alias_code = c.code LIMIT 1)) AS id
         FROM unnest($1::varchar[]) AS c(code)`,
      [codes],
    );
    for (const row of rows) if (row.id) map.set(row.code, row.id);
    return map;
  }

  /** Tên chủ trì (đã bỏ học vị) → users.id; chỉ nhận tên khớp đúng 1 nhân sự đang làm việc. */
  private async resolveOrganizers(keys: Array<string | null>): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    const uniq = [...new Set(keys.filter((k): k is string => !!k))];
    if (!uniq.length) return map;
    const rows: Array<{ k: string; id: string }> = await this.dataSource.query(
      `SELECT k, (array_agg(u.id))[1] AS id
         FROM users u
         JOIN unnest($1::text[]) AS k ON lower(normalize(regexp_replace(trim(u.full_name), '\s+', ' ', 'g'), NFC)) = k
        WHERE u.deleted_at IS NULL AND u.employment_status IN ('active', 'probation')
          AND (u.employee_code IS NULL OR u.employee_code NOT LIKE 'SYS.%')
          -- Chủ trì là cán bộ: loại SV trùng tên (vd "Nguyễn Văn Tuyên" CB 04.275 vs SV K224040557)
          AND NOT EXISTS (SELECT 1 FROM students s WHERE s.user_id = u.id AND s.deleted_at IS NULL)
        GROUP BY k HAVING count(*) = 1`,
      [uniq],
    );
    for (const r of rows) map.set(r.k, r.id);
    return map;
  }

  /** Toàn thể nhân sự: user có mã, chưa nghỉ, không phải SV, không phải tài khoản hệ thống. */
  private async allActiveStaffIds(): Promise<string[]> {
    const rows: Array<{ id: string }> = await this.dataSource.query(
      `SELECT u.id FROM users u
        WHERE u.deleted_at IS NULL AND u.employee_code IS NOT NULL AND u.employee_code NOT LIKE 'SYS.%'
          AND u.employment_status IN ('active', 'probation')
          AND NOT EXISTS (SELECT 1 FROM students s WHERE s.user_id = u.id AND s.deleted_at IS NULL)`,
    );
    return rows.map((x) => x.id);
  }

  private async upsertEvent(
    m: VpdtMappedEvent,
    roomId: string | null,
    organizerId: string,
    desiredUserIds: string[],
    r: VpdtSyncResult,
    secretaryIds?: string[],
  ): Promise<void> {
    // meetings.secretary_id giữ người đầu tiên; đủ mọi thư ký nằm ở vai trò note_taker bên dưới.
    const secretaryId = secretaryIds?.[0] ?? null;
    await this.dataSource.transaction(async (tx) => {
      const [existing] = await tx.query(
        `SELECT id, title, start_time, end_time, room_id, external_location, organizer_id,
                attendee_composition
           FROM meetings WHERE external_source = $1 AND external_event_id = $2 AND deleted_at IS NULL
          FOR UPDATE`,
        [VPDT_SOURCE, m.eventId],
      );
      const status = m.cancelled ? 'cancelled' : 'scheduled';
      let meetingId: string;
      if (!existing) {
        const [row] = await tx.query(
          `INSERT INTO meetings (meeting_code, title, organizer_id, room_id, meeting_mode, status,
                                 start_time, end_time, attendance_enabled, calendar_type, attendee_composition,
                                 external_source, external_event_id, external_updated_at, external_location,
                                 external_synced_at, attendee_scope, secretary_id, created_by)
           VALUES ($1, $2, $3, $4, 'offline', $5, $6, $7, $15, $8, $9, $10, $11, $12, $13, now(), $14, $16, $3)
           RETURNING id`,
          [
            `VPDT-${m.eventId}`, m.title, organizerId, roomId, status, m.startTime, m.endTime,
            m.calendarType, m.attendeeComposition, VPDT_SOURCE, m.eventId, m.updatedAt, m.location,
            m.attendeeScope, m.attendeeScope !== 'NONE', secretaryId,
          ],
        );
        meetingId = row.id;
        r.created++;
      } else {
        meetingId = existing.id;
        // Giữ trạng thái đang họp/đã xong; chỉ đổi khi huỷ, khôi phục lịch huỷ, hoặc VPĐT dời
        // sang giờ chưa tới. Cuộc họp tự bắt đầu / tự kết thúc theo giờ cũ mà không đưa về
        // 'scheduled' thì hiện "đang diễn ra" trước giờ, hoặc nằm mãi ở 'completed'.
        // (Vế phải của SET đọc giá trị cũ nên start_time ở đây là giờ trước khi dời.)
        const moved = `status IN ('in_progress', 'completed') AND start_time <> $4 AND $4 > now()`;
        // VPĐT kéo dài cuộc họp vừa tự đóng tới giờ chưa tới ⇒ họp vẫn đang diễn ra.
        const extended = `status = 'completed' AND end_time <> $5 AND $4 <= now() AND $5 > now()`;
        await tx.query(
          `UPDATE meetings SET title = $2, room_id = $3, start_time = $4, end_time = $5, calendar_type = $6,
                  attendee_composition = $7, external_updated_at = $8, external_location = $9,
                  attendee_scope = $10::text, attendance_enabled = ($10::text <> 'NONE'), organizer_id = $12,
                  secretary_id = CASE WHEN $13 THEN $14::uuid ELSE secretary_id END, external_synced_at = now(), updated_at = now(),
                  status = CASE WHEN $11 THEN 'cancelled'
                                WHEN status = 'cancelled' THEN 'scheduled'
                                WHEN ${moved} THEN 'scheduled'
                                WHEN ${extended} THEN 'in_progress' ELSE status END,
                  actual_start_time = CASE WHEN ${moved} THEN NULL
                                           WHEN actual_start_time = start_time THEN $4 ELSE actual_start_time END,
                  actual_end_time = CASE WHEN ${moved} THEN NULL
                                         WHEN ${extended} THEN NULL
                                         WHEN actual_end_time = end_time THEN $5 ELSE actual_end_time END,
                  cancellation_reason = CASE WHEN $11 THEN 'Huỷ trên VPĐT'
                                             WHEN status = 'cancelled' THEN NULL ELSE cancellation_reason END
            WHERE id = $1`,
          [
            meetingId, m.title, roomId, m.startTime, m.endTime, m.calendarType, m.attendeeComposition,
            m.updatedAt, m.location, m.attendeeScope, m.cancelled, organizerId,
            secretaryIds !== undefined, secretaryId,
          ],
        );
        r.updated++;
        await this.recordScheduleChange(tx, existing, m, roomId, organizerId);
        const old = { start: new Date(existing.start_time), end: new Date(existing.end_time) };
        if (+old.start !== +m.startTime || +old.end !== +m.endTime) {
          await realignAttendance(
            tx, meetingId, old, { start: m.startTime, end: m.endTime },
            await getAttendanceLateGraceMinutes(tx, this.config),
          );
        }
      }

      // Thành viên: thêm người mới; gỡ người không còn trong VPĐT nếu chưa có điểm danh.
      const added = await tx.query(
        `INSERT INTO meeting_participants (meeting_id, user_id, participant_role, invitation_status, is_required,
                                          attendance_required)
         SELECT $1, uid, 'attendee', 'accepted', true, true FROM unnest($2::uuid[]) AS uid
          WHERE NOT EXISTS (SELECT 1 FROM meeting_participants mp WHERE mp.meeting_id = $1 AND mp.user_id = uid)
         RETURNING id`,
        [meetingId, desiredUserIds],
      );
      r.participantsAdded += added.length;
      const removed = await tx.query(
        `DELETE FROM meeting_participants mp
          WHERE mp.meeting_id = $1 AND NOT (mp.user_id = ANY($2::uuid[]))
            AND NOT EXISTS (SELECT 1 FROM attendance_records ar WHERE ar.meeting_id = $1 AND ar.user_id = mp.user_id)
         RETURNING mp.id`,
        [meetingId, desiredUserIds],
      );
      r.participantsRemoved += (Array.isArray(removed[0]) ? removed[0] : removed).length;
      // Đánh dấu thư ký trong danh sách dự (VPĐT: thư ký luôn nằm trong Users); thôi gắn thì trả về
      // thành viên thường.
      if (secretaryIds) {
        await tx.query(
          `UPDATE meeting_participants
              SET participant_role = CASE WHEN user_id = ANY($2::uuid[]) THEN 'note_taker' ELSE 'attendee' END,
                  updated_at = now()
            WHERE meeting_id = $1 AND participant_role IN ('attendee', 'note_taker')
              AND (participant_role = 'note_taker') <> (user_id = ANY($2::uuid[]))`,
          [meetingId, secretaryIds],
        );
      }
    });
  }

  /**
   * Đổi lịch từ VPĐT (2026-12-09): so giá trị cũ ↔ mới của các trường người dự quan tâm
   * (giờ, phòng, chủ trì, tiêu đề) → ghi 1 dòng meeting_events 'vpdt_schedule_changed'
   * (old/new_value_json chỉ chứa trường đổi). FE đọc dòng mới nhất để gắn tag + tô vàng.
   */
  private async recordScheduleChange(
    tx: { query: (sql: string, params?: unknown[]) => Promise<any> },
    old: { id: string; title: string; start_time: Date; end_time: Date; room_id: string | null;
           external_location: string | null; organizer_id: string; attendee_composition: string | null },
    m: VpdtMappedEvent,
    roomId: string | null,
    organizerId: string,
  ): Promise<void> {
    const t = (d: Date | string | null) => (d ? new Date(d).toISOString() : null);
    const oldV: Record<string, unknown> = {};
    const newV: Record<string, unknown> = {};
    const diff = (k: string, a: unknown, b: unknown) => {
      if ((a ?? null) !== (b ?? null)) { oldV[k] = a ?? null; newV[k] = b ?? null; }
    };
    diff('title', old.title, m.title);
    diff('startTime', t(old.start_time), t(m.startTime));
    diff('endTime', t(old.end_time), t(m.endTime));
    if ((old.room_id ?? null) !== (roomId ?? null) || (old.external_location ?? null) !== (m.location ?? null)) {
      const names: Array<{ id: string; name: string }> = await tx.query(
        `SELECT id, room_name AS name FROM rooms WHERE id = ANY($1::uuid[])`,
        [[old.room_id, roomId].filter(Boolean)],
      );
      const nameOf = (id: string | null, loc: string | null) =>
        names.find((x) => x.id === id)?.name ?? loc ?? null;
      oldV.room = nameOf(old.room_id, old.external_location);
      newV.room = nameOf(roomId, m.location);
      if (oldV.room === newV.room) { delete oldV.room; delete newV.room; }
    }
    if (old.organizer_id !== organizerId) {
      const users: Array<{ id: string; employee_code: string | null; full_name: string }> = await tx.query(
        `SELECT id, employee_code, full_name FROM users WHERE id = ANY($1::uuid[])`,
        [[old.organizer_id, organizerId]],
      );
      const nameOf = (id: string, composition: string | null) => {
        const u = users.find((x) => x.id === id);
        return u ? hostNameOf({ employeeCode: u.employee_code, fullName: u.full_name }, composition) : null;
      };
      const before = nameOf(old.organizer_id, old.attendee_composition);
      const after = nameOf(organizerId, m.attendeeComposition) ?? m.organizerName;
      // Cùng một người, chỉ là vừa khớp (hoặc thôi khớp) được với tài khoản thì không phải đổi lịch.
      if (organizerKeyOf(before) !== organizerKeyOf(after)) {
        oldV.organizer = before;
        newV.organizer = after;
      }
    }
    if (!Object.keys(newV).length) return;
    await tx.query(
      `INSERT INTO meeting_events (meeting_id, event_type, source_type, description, old_value_json, new_value_json, metadata_json)
       VALUES ($1, 'vpdt_schedule_changed', 'system', 'Đổi lịch trên VPĐT', $2, $3, $4)`,
      [old.id, oldV, newV, { externalEventId: m.eventId, externalUpdatedAt: m.updatedAt }],
    );
  }
}
