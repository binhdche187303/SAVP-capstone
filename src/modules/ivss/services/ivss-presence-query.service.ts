import { Injectable, Logger, ForbiddenException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AuthzReadRepository } from '../../auth/repositories/authz-read.repository.js';
import { MANAGED_DEPARTMENTS_SQL } from '../../../common/utils/department-tree.util';
import { loadChannelsOfRoom } from '../utils/room-channels.util.js';
import {
  DEFAULT_PASS_GAP_SECONDS,
  inferRoomDirections,
  isRoomCamera,
  loadMeetingPasses,
  loadPassGapSeconds,
} from '../utils/room-passes.util.js';

interface RawEvt {
  /** null = lượt quét ở máy điểm danh không có ảnh. */
  id: string | null;
  event_time: Date | string;
  direction: string | null;
  similarity: string | null;
  sz_uid: string | null;
  source?: 'camera' | 'kiosk';
  device_name?: string | null;
  channel_id?: string | null;
}

interface MeetingAccessEventRow {
  id: string;
  event_time: Date | string;
  user_id: string | null;
  full_name: string | null;
  direction: string | null;
  match_state: string | null;
  similarity: string | null;
  room_name: string | null;
  zone_id: string | null;
  zone_name: string | null;
  camera_id: string | null;
  camera_name: string | null;
  camera_group_name: string | null;
}
interface BoundRow {
  start_time: Date | string;
  end_time: Date | string;
  status: string;
  room_id?: string | null;
}
interface ParticipantRow {
  user_id: string;
  full_name: string | null;
  email: string | null;
  avatar_url: string | null;
  employee_code: string | null;
  department_name: string | null;
}
interface CountRow {
  n: number;
}

export type PresenceMethod = 'interval' | 'approx';
export interface PresenceSegment {
  start: string;
  end: string;
  state: 'present';
  source: 'interval' | 'cluster';
}
export interface SessionResult {
  segments: PresenceSegment[];
  durationMs: number;
  method: PresenceMethod;
  firstAt: string | null;
  lastAt: string | null;
}

interface Bound {
  startMs: number;
  endMs: number;
  status: string;
  roomId: string | null;
}

/**
 * [FIX 2026-08-13] Scope xem presence — mirror resolveScope() của
 * on-time-rate.service.ts, thêm nhánh EMPLOYEE (không có ở template gốc, vì các
 * route analytics khác chặn hẳn EMPLOYEE — route presence này cho tự xem chính mình).
 * isUnrestricted=true (SYSTEM_ADMIN/BUSINESS_ADMIN) bỏ qua mọi field còn lại.
 *
 * [FIX 2026-08-25] Thêm isHostOfMeeting — Employee là host của ĐÚNG meeting đang xem (không
 * phải toàn hệ thống) được xem đủ mọi participant CỦA MEETING NÀY, giống selfUserId nhưng mở
 * rộng hơn 1 người. CỐ Ý KHÔNG đổi selfUserId (vẫn giữ = callerId) khi là host — IvssPresenceReportService
 * (PDF export) chặn theo `scope.selfUserId !== null`, đổi selfUserId sẽ vô tình mở khoá PDF
 * cho host-employee, NGOÀI PHẠM VI yêu cầu này (cần quyết định sản phẩm riêng, chưa làm).
 */
export interface IvssPresenceScope {
  viewerRole: 'SYSTEM_ADMIN' | 'BUSINESS_ADMIN' | 'MANAGER' | 'EMPLOYEE';
  isUnrestricted: boolean;
  /** Chỉ có giá trị khi viewerRole = MANAGER. */
  scopeDepartmentIds: string[] | null;
  /** Chỉ có giá trị khi viewerRole = EMPLOYEE — phải khớp đúng userId đang xem. */
  selfUserId: string | null;
  /** [FIX 2026-08-25] true khi callerId = meetings.host_id CỦA ĐÚNG meetingId truyền vào
   * resolveScope() — chỉ có ý nghĩa khi viewerRole = EMPLOYEE. Luôn resolve LẠI theo từng
   * meetingId cụ thể (KHÔNG cache/global) nên KHÔNG rò rỉ sang meeting khác mà caller không
   * phải host. */
  isHostOfMeeting: boolean;
}

/**
 * IvssPresenceQueryService (IPD-001 #41+#42) — READ-ONLY: dựng present-segments per (meeting,user)
 * từ iot_device_events (ivss_face_event) → #41 duration + #42 timeline. 1 nguồn (buildSession), không lệch.
 *
 * B1 enter-enter → đóng enter cũ tại min(t, openEnter+gap). B2 leave-không-enter → ném vào cluster.
 * B3 clip segment vào [start,end] trước duration/absentGaps. C5 cluster 1-điểm → +gap.
 * OQ-1 interval ưu tiên (seen trong interval bị nuốt; ngoài → cluster). C1 dedup (event_time,direction).
 * C2 method honesty. C4 unmatchedCount tách location/identity. SEC-03 bind. ARCH-01 KHÔNG mutate.
 */
@Injectable()
export class IvssPresenceQueryService {
  private readonly logger = new Logger(IvssPresenceQueryService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly authzRepo: AuthzReadRepository,
  ) {}

  /**
   * [FIX 2026-08-13] Resolve scope người gọi — public vì
   * IvssPresenceReportService cần gọi trước khi build PDF (chặn EMPLOYEE hẳn,
   * khác JSON endpoint chỉ lọc).
   *
   * [FIX 2026-08-25] Thêm tham số bắt buộc `meetingId` — cần để xác định Employee có phải
   * host CỦA ĐÚNG meeting đang xem hay không (meetings.host_id). Role SYSTEM_ADMIN/
   * BUSINESS_ADMIN/MANAGER KHÔNG đổi gì (không cần biết host, trả về y hệt trước fix).
   */
  async resolveScope(
    callerId: string,
    meetingId: string,
  ): Promise<IvssPresenceScope> {
    const { roles } =
      await this.authzRepo.getEffectiveRolesAndPermissions(callerId);

    if (roles.includes('SYSTEM_ADMIN')) {
      return {
        viewerRole: 'SYSTEM_ADMIN',
        isUnrestricted: true,
        scopeDepartmentIds: null,
        selfUserId: null,
        isHostOfMeeting: false,
      };
    }
    if (roles.includes('BUSINESS_ADMIN')) {
      return {
        viewerRole: 'BUSINESS_ADMIN',
        isUnrestricted: true,
        scopeDepartmentIds: null,
        selfUserId: null,
        isHostOfMeeting: false,
      };
    }
    if (roles.includes('MANAGER')) {
      const scopeDepartmentIds = await this.getManagerDepartmentIds(callerId);
      // Manager chủ trì ĐÚNG meeting này (vd Hiệu trưởng) → xem đủ participant như host Employee.
      const isHostOfMeeting = await this.isCallerHostOfMeeting(
        callerId,
        meetingId,
      );
      return {
        viewerRole: 'MANAGER',
        isUnrestricted: false,
        scopeDepartmentIds,
        selfUserId: null,
        isHostOfMeeting,
      };
    }
    // EMPLOYEE (hoặc role khác lỡ được cấp quyền ngoài dự kiến) → mặc định chỉ tự xem chính
    // mình; MỞ THÊM [FIX 2026-08-25]: nếu là host của ĐÚNG meeting đang xem → xem đủ mọi
    // participant CỦA MEETING NÀY (assertCanViewUser/filterParticipantsByScope bên dưới).
    const isHostOfMeeting = await this.isCallerHostOfMeeting(
      callerId,
      meetingId,
    );
    return {
      viewerRole: 'EMPLOYEE',
      isUnrestricted: false,
      scopeDepartmentIds: null,
      selfUserId: callerId,
      isHostOfMeeting,
    };
  }

  /** [FIX 2026-08-25] Nguồn xác định host đáng tin cậy — đọc thẳng meetings.host_id (DB),
   * KHÔNG tin field client tự gửi lên. */
  private async isCallerHostOfMeeting(
    callerId: string,
    meetingId: string,
  ): Promise<boolean> {
    const rows: Array<{ host_id: string | null }> =
      await this.dataSource.manager.query(
        `SELECT host_id FROM meetings WHERE id = $1 LIMIT 1`,
        [meetingId],
      );
    return rows[0]?.host_id === callerId;
  }

  /** Chặn 403 khi xem 1 người cụ thể (userPresence) không nằm trong scope. */
  private async assertCanViewUser(
    scope: IvssPresenceScope,
    targetUserId: string,
  ): Promise<void> {
    if (scope.isUnrestricted) return;
    // [FIX 2026-08-25] Host của ĐÚNG meeting đang xem → xem đủ mọi participant CỦA MEETING
    // NÀY (scope đã resolve theo đúng meetingId, KHÔNG rò rỉ sang meeting khác).
    if (scope.isHostOfMeeting) return;

    if (scope.selfUserId !== null) {
      if (scope.selfUserId === targetUserId) return;
      throw new ForbiddenException({
        success: false,
        message: 'You can only view your own presence data',
        error: { code: 'SELF_ONLY', details: {} },
      });
    }

    if (scope.scopeDepartmentIds !== null) {
      const departmentId = await this.getUserDepartmentId(targetUserId);
      if (departmentId && scope.scopeDepartmentIds.includes(departmentId)) {
        return;
      }
      throw new ForbiddenException({
        success: false,
        message: 'Đơn vị này nằm ngoài phạm vi của bạn. Trưởng nhóm chỉ xem được đơn vị mình được gán làm trưởng — liên hệ Quản trị nghiệp vụ để gán trưởng đơn vị.',
        error: { code: 'DEPARTMENT_OUT_OF_SCOPE', details: {} },
      });
    }

    throw new ForbiddenException({
      success: false,
      message: 'You do not have permission to view this presence data',
      error: { code: 'PERMISSION_DENIED', details: {} },
    });
  }

  /** Lọc danh sách participant theo scope — dùng cho getMeetingPresence (im lặng, KHÔNG 403). */
  private async filterParticipantsByScope(
    participants: ParticipantRow[],
    scope: IvssPresenceScope,
  ): Promise<ParticipantRow[]> {
    if (scope.isUnrestricted) return participants;
    // [FIX 2026-08-25] Host của ĐÚNG meeting đang xem → KHÔNG lọc, trả đủ mọi participant.
    if (scope.isHostOfMeeting) return participants;

    if (scope.selfUserId !== null) {
      return participants.filter((p) => p.user_id === scope.selfUserId);
    }

    if (scope.scopeDepartmentIds !== null) {
      if (scope.scopeDepartmentIds.length === 0 || participants.length === 0) {
        return [];
      }
      const rows: Array<{ user_id: string }> =
        await this.dataSource.manager.query(
          `SELECT id AS user_id FROM users
          WHERE id = ANY($1::uuid[]) AND department_id = ANY($2::uuid[])`,
          [participants.map((p) => p.user_id), scope.scopeDepartmentIds],
        );
      const allowed = new Set(rows.map((r) => r.user_id));
      return participants.filter((p) => allowed.has(p.user_id));
    }

    return [];
  }

  private async getManagerDepartmentIds(userId: string): Promise<string[]> {
    const rows: Array<{ id: string }> = await this.dataSource.manager.query(
      // BGH (leadership_title) xem mọi đơn vị — cùng quy ước với analytics/report-scope.
      MANAGED_DEPARTMENTS_SQL,
      [userId],
    );
    return rows.map((r) => r.id);
  }

  private async getUserDepartmentId(userId: string): Promise<string | null> {
    const rows: Array<{ department_id: string | null }> =
      await this.dataSource.manager.query(
        `SELECT department_id FROM users WHERE id = $1 LIMIT 1`,
        [userId],
      );
    return rows[0]?.department_id ?? null;
  }

  // ── #41 + #42 per-user ──────────────────────────────────────────────────
  async getUserPresence(
    meetingId: string,
    userId: string,
    callerId: string,
  ): Promise<{
    duration: {
      durationMs: number;
      method: PresenceMethod;
      segmentCount: number;
      presentRatio: number;
    };
    timeline: {
      segments: PresenceSegment[];
      absentGaps: Array<{ start: string; end: string }>;
      events: Array<{
        id: string | null;
        at: string;
        direction: string | null;
        similarity: string | null;
        source?: 'kiosk';
        deviceName?: string | null;
      }>;
      unmatchedCount: number;
    };
  } | null> {
    const scope = await this.resolveScope(callerId, meetingId);
    await this.assertCanViewUser(scope, userId);

    const bound = await this.loadBound(meetingId);
    if (!bound) return null;

    const gapMs = (await this.getGapThresholdSeconds()) * 1000;
    const events = await this.loadEvents(meetingId, userId);
    const unmatchedCount = await this.loadUnmatchedLocationCount(
      meetingId,
      userId,
    );

    const roomChannels = await loadChannelsOfRoom(
      this.dataSource.manager,
      bound.roomId,
    );
    const shown = inferRoomDirections(
      events,
      roomChannels,
      bound.startMs,
      gapMs,
    );
    const session = this.sessionOf(events, roomChannels, bound, gapMs);
    const presentRatio = this.ratio(session.durationMs, bound);

    return {
      duration: {
        durationMs: session.durationMs,
        method: session.method,
        segmentCount: session.segments.length,
        presentRatio,
      },
      timeline: {
        segments: session.segments,
        absentGaps: this.absentGaps(session.segments, bound),
        events: events.map((e, i) => ({
          id: e.id, // dùng chung GET /ivss/device-events/:eventId/snapshot (Room Access Logs)
          at: new Date(e.event_time).toISOString(),
          direction: shown[i],
          similarity: e.similarity, // SEC-01: metadata-only, KHÔNG ảnh
          ...(e.source === 'kiosk' && {
            source: e.source,
            deviceName: e.device_name,
          }),
        })),
        unmatchedCount,
      },
    };
  }

  // ── per-meeting summary ─────────────────────────────────────────────────
  async getMeetingPresence(
    meetingId: string,
    callerId: string,
  ): Promise<{
    participants: Array<{
      userId: string;
      fullName: string | null;
      email: string | null;
      avatarUrl: string | null;
      employeeCode: string | null;
      departmentName: string | null;
      durationMs: number;
      method: PresenceMethod;
      segmentCount: number;
      presentRatio: number;
      unmatchedCount: number;
    }>;
    meetingUnmatchedIdentityCount: number;
  } | null> {
    const bound = await this.loadBound(meetingId);
    if (!bound) return null;

    const scope = await this.resolveScope(callerId, meetingId);
    const gapMs = (await this.getGapThresholdSeconds()) * 1000;
    // [FIX 2026-08-13] Lọc participant theo scope người gọi — im lặng (KHÔNG 403), EMPLOYEE
    // chỉ còn đúng 1 dòng của chính họ, MANAGER chỉ còn participant thuộc phòng ban mình quản
    // lý (lỗ hổng cũ: trước đây KHÔNG có bước lọc này, Manager xem được MỌI meeting).
    const participants = await this.filterParticipantsByScope(
      await this.loadParticipants(meetingId),
      scope,
    );

    const roomChannels = await loadChannelsOfRoom(
      this.dataSource.manager,
      bound.roomId,
    );
    const rows: Array<{
      userId: string;
      fullName: string | null;
      email: string | null;
      avatarUrl: string | null;
      employeeCode: string | null;
      departmentName: string | null;
      durationMs: number;
      method: PresenceMethod;
      segmentCount: number;
      presentRatio: number;
      unmatchedCount: number;
    }> = [];
    for (const p of participants) {
      const events = await this.loadEvents(meetingId, p.user_id);
      const unmatchedCount = await this.loadUnmatchedLocationCount(
        meetingId,
        p.user_id,
      );
      const session = this.sessionOf(events, roomChannels, bound, gapMs);
      rows.push({
        userId: p.user_id,
        fullName: p.full_name,
        email: p.email,
        avatarUrl: p.avatar_url,
        employeeCode: p.employee_code,
        departmentName: p.department_name,
        durationMs: session.durationMs,
        method: session.method, // C2
        segmentCount: session.segments.length,
        presentRatio: this.ratio(session.durationMs, bound),
        unmatchedCount,
      });
    }

    // C4: unmatched-identity là của meeting (không gắn user).
    const meetingUnmatchedIdentityCount =
      await this.loadMeetingUnmatchedIdentityCount(meetingId);

    return { participants: rows, meetingUnmatchedIdentityCount };
  }

  /** Nhật ký vào/ra chi tiết của một cuộc họp, dùng cho màn theo dõi phòng họp. */
  async getMeetingAccessEvents(meetingId: string, callerId: string) {
    const bound = await this.loadBound(meetingId);
    if (!bound) return null;

    // Nhật ký của phòng họp được chia sẻ cho người tham gia trong đúng cuộc họp.
    // Không mở quyền xem cho người ngoài cuộc họp và không áp dụng scope phòng ban
    // của màn quản trị vào luồng theo dõi trực tiếp này.
    const participantRows: Array<{ user_id: string }> =
      await this.dataSource.manager.query(
        `SELECT user_id
           FROM meeting_participants
          WHERE meeting_id = $1
            AND user_id = $2
            AND invitation_status <> 'declined'
          LIMIT 1`,
        [meetingId, callerId],
      );
    if (!participantRows.length) {
      const isHost = await this.isCallerHostOfMeeting(callerId, meetingId);
      if (!isHost) {
        throw new ForbiddenException({
          success: false,
          message: 'Only meeting participants can view meeting access events',
          error: { code: 'MEETING_PARTICIPANT_ONLY', details: {} },
        });
      }
    }

    const rows: MeetingAccessEventRow[] = await this.dataSource.manager.query(
      `SELECT e.id,
              e.event_time,
              NULLIF(e.payload_json->>'userId', '')::uuid AS user_id,
              u.full_name,
              e.payload_json->>'direction' AS direction,
              e.payload_json->>'matchState' AS match_state,
              e.payload_json->>'similarity' AS similarity,
              r.room_name,
              e.zone_id,
              z.zone_name,
              e.device_id AS camera_id,
              d.device_name AS camera_name,
              (
                SELECT string_agg(DISTINCT cg.group_name, ', ' ORDER BY cg.group_name)
                  FROM camera_group_members cgm
                  JOIN camera_groups cg ON cg.id = cgm.group_id
                 WHERE cgm.device_id = e.device_id
              ) AS camera_group_name
         FROM iot_device_events e
         LEFT JOIN users u ON u.id = NULLIF(e.payload_json->>'userId', '')::uuid
         LEFT JOIN rooms r ON r.id = e.room_id
         LEFT JOIN zones z ON z.id = e.zone_id
         LEFT JOIN iot_devices d ON d.id = e.device_id
        WHERE e.event_type = 'ivss_face_event'
          AND e.meeting_id = $1
        UNION ALL
       SELECT ae.id,
              ae.event_time,
              ae.user_id,
              u2.full_name,
              CASE WHEN ae.event_type = 'check_out' THEN 'leave' ELSE 'enter' END AS direction,
              'camera_verified' AS match_state,
              ae.confidence_score::text AS similarity,
              r2.room_name,
              NULL AS zone_id,
              NULL AS zone_name,
              ae.device_id AS camera_id,
              COALESCE(d2.device_name, k2.name, ae.metadata_json->>'cameraName') AS camera_name,
              (
                SELECT string_agg(DISTINCT cg2.group_name, ', ' ORDER BY cg2.group_name)
                  FROM camera_group_members cgm2
                  JOIN camera_groups cg2 ON cg2.id = cgm2.group_id
                 WHERE cgm2.device_id = ae.device_id
              ) AS camera_group_name
         FROM attendance_events ae
         LEFT JOIN users u2 ON u2.id = ae.user_id
         LEFT JOIN rooms r2 ON r2.id = ae.room_id
         LEFT JOIN iot_devices d2 ON d2.id = ae.device_id
         LEFT JOIN attendance_kiosks k2 ON ae.source_type = 'kiosk' AND k2.id::text = ae.metadata_json->>'kioskId'
        WHERE ae.meeting_id = $1
          AND ae.event_type IN ('check_in', 'check_out')
        ORDER BY event_time DESC
        LIMIT 200`,
      [meetingId],
    );
    const shown = await this.accessLogDirections(meetingId, rows);

    return {
      meetingId,
      roomName: rows.find((r) => r.room_name)?.room_name ?? null,
      events: rows.map((r) => ({
        id: r.id,
        eventTime: new Date(r.event_time).toISOString(),
        userId: r.user_id,
        fullName: r.full_name ?? (r.user_id ? 'Chưa rõ danh tính' : 'Người chưa xác định'),
        direction: shown.get(r.id) ?? r.direction,
        matchState: r.match_state,
        similarity: r.similarity === null ? null : Number(r.similarity),
        zoneId: r.zone_id,
        zoneName: r.zone_name,
        cameraId: r.camera_id,
        cameraName: r.camera_name,
        cameraGroupName: r.camera_group_name,
        isStranger: !r.user_id,
        isUnmatched: typeof r.match_state === 'string' && r.match_state.startsWith('unmatched'),
      })),
    };
  }

  /**
   * Hướng vào/ra phòng của các lượt camera trong nhật ký. Mốc điểm danh đã là một dòng riêng, nên
   * lượt camera cùng người, cùng hướng, sát mốc đó chỉ là ghi nhận để không báo hai lần.
   */
  private async accessLogDirections(
    meetingId: string,
    rows: MeetingAccessEventRow[],
  ): Promise<Map<string, string | null>> {
    const passes = await loadMeetingPasses(this.dataSource.manager, [
      meetingId,
    ]);
    const gapMs = (await this.getGapThresholdSeconds()) * 1000;
    const cameraIds = new Set(passes.map((p) => p.id));
    const marks = rows.filter((r) => !cameraIds.has(r.id));
    const ms = (t: Date | string) => new Date(t).getTime();
    return new Map(
      passes
        .filter((p) => p.source !== 'kiosk')
        .map((p) => [
          p.id,
          marks.some(
            (r) =>
              r.user_id === p.user_id &&
              r.direction === p.direction &&
              Math.abs(ms(r.event_time) - ms(p.event_time)) <= gapMs,
          )
            ? 'seen'
            : p.direction,
        ]),
    );
  }

  /** Thời gian có mặt, tính theo hướng vào/ra phòng đã suy ra để khớp với danh sách lượt hiển thị. */
  private sessionOf(
    events: RawEvt[],
    roomChannels: string[],
    bound: Bound,
    gapMs: number,
  ): SessionResult {
    const dirs = inferRoomDirections(
      events,
      roomChannels,
      bound.startMs,
      gapMs,
    );
    const passes = events
      .map((e, i) => ({
        ...e,
        direction: dirs[i],
        roomCamera: isRoomCamera(e, roomChannels),
      }))
      // Lượt lặp của cùng một lần đi qua không được kéo dài thời gian sau khi đã ra.
      .filter((e) => !e.roomCamera || e.direction !== 'seen');
    return this.buildSession(passes, bound, gapMs);
  }

  // ── CORE: buildSession (B1/B2/B3 + interval/cluster/hở + dedup) ──────────
  private buildSession(
    events: Array<RawEvt & { roomCamera: boolean }>,
    bound: Bound,
    gapMs: number,
  ): SessionResult {
    // C1 dedup (event_time, direction).
    const seen = new Set<string>();
    const ev = events
      .filter((e) => {
        const k = `${new Date(e.event_time).getTime()}|${e.direction ?? ''}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      })
      .sort(
        (a, b) =>
          new Date(a.event_time).getTime() - new Date(b.event_time).getTime(),
      );

    if (ev.length === 0) {
      return {
        segments: [],
        durationMs: 0,
        method: 'approx',
        firstAt: null,
        lastAt: null,
      };
    }

    const raw: Array<{
      start: number;
      end: number;
      source: 'interval' | 'cluster';
    }> = [];
    let method: PresenceMethod = 'interval';
    let openEnter: number | null = null;
    // Quét ở máy điểm danh, hoặc camera trước phòng thấy vào: coi như ở lại tới khi thấy ra
    // (cùng cách với trang live).
    let staysOpen = false;
    let clusterStart: number | null = null;
    let clusterLast: number | null = null;
    let lastActivity = 0;

    const flushCluster = () => {
      if (clusterStart !== null && clusterLast !== null) {
        // C5: cluster 1-điểm → kéo dài 1 nhịp gap (approx "hiện diện ≥1 nhịp").
        const end =
          clusterStart === clusterLast
            ? Math.min(clusterStart + gapMs, bound.endMs)
            : clusterLast;
        raw.push({ start: clusterStart, end, source: 'cluster' });
        method = 'approx';
        clusterStart = null;
        clusterLast = null;
      }
    };
    const addToCluster = (t: number) => {
      if (clusterStart === null) {
        clusterStart = t;
        clusterLast = t;
      } else if (t - (clusterLast as number) <= gapMs) {
        clusterLast = t;
      } else {
        flushCluster();
        clusterStart = t;
        clusterLast = t;
      }
    };

    for (const e of ev) {
      const t = new Date(e.event_time).getTime();
      lastActivity = t;
      const dir = e.direction;
      if (dir === 'enter') {
        flushCluster();
        if (openEnter !== null && staysOpen) continue;
        if (openEnter !== null) {
          // B1: đóng enter cũ tại min(t, openEnter+gap) — KHÔNG kéo tới enter mới.
          const end = Math.max(Math.min(t, openEnter + gapMs), openEnter);
          raw.push({ start: openEnter, end, source: 'interval' });
          method = 'approx';
        }
        openEnter = t;
        staysOpen = e.source === 'kiosk' || e.roomCamera;
        if (e.source === 'kiosk') method = 'approx';
      } else if (dir === 'leave') {
        if (openEnter !== null) {
          flushCluster();
          raw.push({
            start: openEnter,
            end: Math.max(t, openEnter),
            source: 'interval',
          });
          openEnter = null;
        } else {
          // B2: leave-không-enter → ném vào cluster (giữ bằng chứng), approx.
          addToCluster(t);
          method = 'approx';
        }
      } else {
        // seen | lạ
        if (openEnter !== null) continue; // OQ-1: nuốt trong interval
        addToCluster(t);
      }
    }
    flushCluster();

    if (openEnter !== null) {
      // OQ-3 segment hở.
      const endOrNow = Math.min(Date.now(), bound.endMs);
      const closeAt = Math.max(
        staysOpen ? endOrNow : Math.min(endOrNow, lastActivity + gapMs),
        openEnter,
      );
      raw.push({ start: openEnter, end: closeAt, source: 'interval' });
      if (staysOpen) method = 'approx';
    }

    // B3: clip vào [startMs, endMs].
    const clipped: PresenceSegment[] = [];
    for (const s of raw) {
      const start = Math.max(s.start, bound.startMs);
      const end = Math.min(s.end, bound.endMs);
      if (end > start) {
        clipped.push({
          start: new Date(start).toISOString(),
          end: new Date(end).toISOString(),
          state: 'present',
          source: s.source,
        });
      }
    }

    let durationMs = clipped.reduce(
      (sum, s) =>
        sum + (new Date(s.end).getTime() - new Date(s.start).getTime()),
      0,
    );
    if (clipped.length === 0) {
      // mọi segment ngoài bound → approx first→last (clamp bound).
      const f = Math.max(new Date(ev[0].event_time).getTime(), bound.startMs);
      const l = Math.min(lastActivity, bound.endMs);
      durationMs = Math.max(0, l - f);
      method = 'approx';
    }

    return {
      segments: clipped,
      durationMs,
      method,
      firstAt: new Date(ev[0].event_time).toISOString(),
      lastAt: new Date(lastActivity).toISOString(),
    };
  }

  private ratio(durationMs: number, bound: Bound): number {
    const len = bound.endMs - bound.startMs;
    if (len <= 0) return 0;
    return Math.min(1, Math.max(0, durationMs / len)); // OQ-7 clamp ≤ 1
  }

  private absentGaps(
    segments: PresenceSegment[],
    bound: Bound,
  ): Array<{ start: string; end: string }> {
    const gaps: Array<{ start: string; end: string }> = [];
    let cursor = bound.startMs;
    const sorted = [...segments].sort(
      (a, b) => new Date(a.start).getTime() - new Date(b.start).getTime(),
    );
    for (const s of sorted) {
      const sStart = new Date(s.start).getTime();
      const sEnd = new Date(s.end).getTime();
      if (sStart > cursor) {
        gaps.push({
          start: new Date(cursor).toISOString(),
          end: new Date(sStart).toISOString(),
        });
      }
      cursor = Math.max(cursor, sEnd);
    }
    if (cursor < bound.endMs) {
      gaps.push({
        start: new Date(cursor).toISOString(),
        end: new Date(bound.endMs).toISOString(),
      });
    }
    return gaps;
  }

  // ── data access (READ-ONLY, SEC-03 bind) ─────────────────────────────────
  private async loadBound(meetingId: string): Promise<Bound | null> {
    const rows: BoundRow[] = await this.dataSource.manager.query(
      `SELECT COALESCE(actual_start_time, start_time) AS start_time,
              COALESCE(actual_end_time, end_time) AS end_time,
              status,
              room_id
         FROM meetings WHERE id = $1 LIMIT 1`,
      [meetingId],
    );
    const m = rows[0];
    if (!m) return null;
    return {
      startMs: new Date(m.start_time).getTime(),
      endMs: new Date(m.end_time).getTime(),
      status: m.status,
      roomId: m.room_id ?? null,
    };
  }

  private async loadEvents(
    meetingId: string,
    userId: string,
  ): Promise<RawEvt[]> {
    return this.dataSource.manager.query(
      `SELECT e.id,
              e.event_time,
              e.payload_json->>'direction'  AS direction,
              e.payload_json->>'similarity' AS similarity,
              e.payload_json->>'szUid'      AS sz_uid,
              'camera' AS source,
              NULL::text AS device_name,
              e.payload_json->>'channelId' AS channel_id
         FROM iot_device_events e
        WHERE e.event_type = 'ivss_face_event'
          AND e.meeting_id = $1
          AND e.payload_json->>'userId' = $2
          AND e.payload_json->>'matchState' = 'matched'
        UNION ALL
       -- Quét ở máy điểm danh; id là lượt quét để lấy được ảnh.
       SELECT s.id, ae.event_time, 'enter', s.score::text, NULL, 'kiosk', k.name, NULL
         FROM attendance_events ae
         LEFT JOIN attendance_kiosks k ON k.id::text = ae.metadata_json->>'kioskId'
         LEFT JOIN attendance_kiosk_scans s
                ON s.kiosk_id = k.id AND s.scanned_at = ae.event_time AND s.user_id = ae.user_id
               AND s.meeting_id = ae.meeting_id AND s.media_file_id IS NOT NULL
        WHERE ae.source_type = 'kiosk' AND ae.meeting_id = $1 AND ae.user_id = $2::uuid
        ORDER BY event_time ASC`,
      [meetingId, userId],
    );
  }

  private async loadUnmatchedLocationCount(
    meetingId: string,
    userId: string,
  ): Promise<number> {
    const rows: CountRow[] = await this.dataSource.manager.query(
      `SELECT COUNT(*)::int AS n FROM iot_device_events e
        WHERE e.event_type = 'ivss_face_event'
          AND e.meeting_id = $1
          AND e.payload_json->>'userId' = $2
          AND e.payload_json->>'matchState' = 'unmatched_location'`,
      [meetingId, userId],
    );
    return rows[0]?.n ?? 0;
  }

  private async loadMeetingUnmatchedIdentityCount(
    meetingId: string,
  ): Promise<number> {
    const rows: CountRow[] = await this.dataSource.manager.query(
      `SELECT COUNT(*)::int AS n FROM iot_device_events e
        WHERE e.event_type = 'ivss_face_event'
          AND e.meeting_id = $1
          AND e.payload_json->>'matchState' = 'unmatched_identity'`,
      [meetingId],
    );
    return rows[0]?.n ?? 0;
  }

  private async loadParticipants(meetingId: string): Promise<ParticipantRow[]> {
    return this.dataSource.manager.query(
      `SELECT mp.user_id, u.full_name, u.email, u.avatar_url, u.employee_code,
              d.department_name
         FROM meeting_participants mp
         JOIN users u ON u.id = mp.user_id
         LEFT JOIN departments d ON d.id = u.department_id
        WHERE mp.meeting_id = $1`,
      [meetingId],
    );
  }

  /** OQ-5: system_configs[ivss.presence.gap_threshold_seconds] → default 120. */
  private async getGapThresholdSeconds(): Promise<number> {
    try {
      return await loadPassGapSeconds(this.dataSource.manager);
    } catch (e) {
      this.logger.warn(
        `read gap_threshold failed: ${e instanceof Error ? e.message : 'unknown'}`,
      );
    }
    return DEFAULT_PASS_GAP_SECONDS;
  }
}
