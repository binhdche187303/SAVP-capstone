import { filterValues } from '../../../common/utils/filter-selection.js';
import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { ConfigService } from '@nestjs/config';
import {
  StrangerAlertHook,
  StrangerAlertInput,
} from '../../../common/ports/stranger-alert-hook.js';
import { WebsocketService } from '../../websocket/websocket.service.js';
import { ListStrangerAlertsQueryDto } from '../dto/list-stranger-alerts.query.dto.js';
import { ReviewStrangerDto } from '../dto/review-stranger.dto.js';
import { DismissStrangerDto, ReopenStrangerDto } from '../dto/dismiss-stranger.dto.js';
import { AlertRulesService } from '../../alerts/services/alert-rules.service.js';
import { AlertsService } from '../../alerts/services/alerts.service.js';

interface StrangerRow {
  device_id: string;
  device_code: string | null;
  device_name: string | null;
  stranger_id: string | null;
  first_seen: Date | string;
  last_seen: Date | string;
  hit_count: number;
  room_id: string | null;
  room_name: string | null;
  zone_name: string | null;
  similarity: string | null;
  latest_event_id: string;
  snapshot_event_id: string | null;
  snapshot_file_id: string | null;
  dismissed_at: string | null;
  dismissed_by_name: string | null;
  dismiss_reason: string | null;
  dismiss_note: string | null;
}

/**
 * StrangerAlertService (SAL-001 / #20) — cảnh báo khuôn mặt lạ + read-list admin.
 *
 * onStranger: throttle in-memory (gate ALERT, KHÔNG gate raw — raw đã lưu ở iot) →
 * rule (suppressed → dừng) → `AlertsService.recordAlert()` → WS room-scoped
 * (null-room-safe). NC-1 không deny. Metadata-only (KHÔNG base64). DATA-01 no migration.
 *
 * Thông báo (in-app/email theo `alert_rules.channels`, người nhận = quyền
 * security_alert.read: MANAGER + BA + SA) do `SecurityAlertNotifierService` gửi KHI
 * `recordAlert()` tạo alert MỚI — người lạ xuất hiện lại khi alert cũ còn mở chỉ bump,
 * KHÔNG gửi lại. Service này KHÔNG tự gửi notification/email (trước đây gửi riêng cho
 * SA/BA mỗi 5 phút/camera và email theo env STRANGER_ALERT_EMAIL_ENABLED).
 * `zoneId` = khu vực của thiết bị (iot_devices.zone_id) → mỗi khu vực 1 alert mở riêng;
 * thiết bị chưa gán khu vực → null (gộp toàn hệ thống như cũ).
 */
@Injectable()
export class StrangerAlertService implements StrangerAlertHook {
  private readonly logger = new Logger(StrangerAlertService.name);
  private static readonly DEFAULT_THROTTLE_SECONDS = 300;
  private static readonly DEFAULT_WINDOW_MINUTES = 1440;
  /** ⚠ in-memory: single-instance + reset khi restart (spec §3.1 FR-003). Chỉ giảm tải ghi DB. */
  private readonly lastAlertAt = new Map<string, number>();

  constructor(
    private readonly dataSource: DataSource,
    private readonly configService: ConfigService,
    private readonly websocketService: WebsocketService,
    private readonly alertRulesService: AlertRulesService,
    private readonly alertsService: AlertsService,
  ) {}

  async onStranger(evt: StrangerAlertInput): Promise<void> {
    // Throttle: 1 lần xử lý / device / window (KHÔNG gate raw — raw đã lưu ở iot).
    const throttleMs =
      this.configService.get<number>(
        'STRANGER_ALERT_THROTTLE_SECONDS',
        StrangerAlertService.DEFAULT_THROTTLE_SECONDS,
      ) * 1000;
    const now = Date.now();
    const last = this.lastAlertAt.get(evt.deviceId);
    if (last !== undefined && now - last < throttleMs) {
      return;
    }
    this.lastAlertAt.set(evt.deviceId, now);

    // Metadata-only payload (KHÔNG base64/snapshot).
    const meta = {
      deviceId: evt.deviceId,
      roomId: evt.roomId,
      strangerId: evt.strangerId,
      similarity: evt.similarity,
      capturedAt: evt.capturedAt.toISOString(),
    };

    // Khu vực của thiết bị → dedupe/rule theo khu vực (null = toàn hệ thống).
    const zoneId = await this.resolveDeviceZone(evt.deviceId);
    const { suppressed, rule } = await this.alertRulesService.findEffectiveRule(
      'stranger',
      zoneId,
    );
    if (suppressed) return; // AF1: rule tắt tường minh — dừng CẢ alert lẫn WS.

    try {
      // deviceCode/roomName để notifier dựng nội dung thông báo.
      const roomName = await this.resolveRoomName(evt.roomId);
      // occurredAt + occurrences[0]: lượt đầu cũng có sourceEventId (alert mới chèn
      // payload nguyên vẹn; các lượt sau bumpOccurrence tự nối entry).
      const eventId = evt.eventId ?? null;
      await this.alertsService.recordAlert({
        alertType: 'stranger',
        zoneId,
        ruleId: rule?.id ?? null,
        sourceEventId: eventId,
        triggeredAt: evt.capturedAt,
        payloadJson: {
          ...meta,
          deviceCode: evt.deviceCode,
          roomName,
          occurredAt: meta.capturedAt,
          occurrences: [
            {
              userId: null,
              sourceEventId: eventId,
              occurredAt: meta.capturedAt,
            },
          ],
        },
      });
    } catch (e) {
      // NotThrow riêng — lỗi ghi security_alerts KHÔNG được chặn WS.
      this.logger.error(
        `recordAlert failed (device=${evt.deviceId}): ${
          e instanceof Error ? e.message : 'unknown'
        }`,
      );
    }

    // WS room-scoped (null-room-safe).
    if (evt.roomId) {
      this.websocketService.emitToRoom(
        `room:${evt.roomId}`,
        'face.stranger.alert',
        meta,
      );
    }
  }

  private async resolveDeviceZone(deviceId: string): Promise<string | null> {
    try {
      const rows: { zone_id: string | null }[] =
        await this.dataSource.manager.query(
          `SELECT zone_id FROM iot_devices WHERE id = $1 LIMIT 1`,
          [deviceId],
        );
      return rows[0]?.zone_id ?? null;
    } catch {
      return null; // lỗi tra khu vực → fallback toàn hệ thống, KHÔNG chặn luồng cảnh báo.
    }
  }

  private async resolveRoomName(roomId: string | null): Promise<string | null> {
    if (!roomId) return null;
    const rows: { room_name: string | null }[] =
      await this.dataSource.manager.query(
        `SELECT room_name FROM rooms WHERE id = $1 LIMIT 1`,
        [roomId],
      );
    return rows[0]?.room_name ?? roomId;
  }

  async list(query: ListStrangerAlertsQueryDto): Promise<{
    data: Array<{
      deviceId: string;
      deviceCode: string | null;
      strangerId: string | null;
      roomId: string | null;
      roomName: string | null;
      zoneName: string | null;
      similarity: string | null;
      firstSeen: Date | string;
      lastSeen: Date | string;
      hitCount: number;
      latestEventId: string;
      snapshotEventId: string | null;
      snapshotFileId: string | null;
      dismissedAt: string | null;
      dismissedBy: string | null;
      dismissReason: string | null;
      dismissNote: string | null;
    }>;
    meta: { page: number; limit: number; total: number; captureEnabled: boolean };
  }> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const offset = (page - 1) * limit;

    // Có from/to ⇒ lọc theo khoảng ngày giờ VN; không có ⇒ giữ hành vi cũ (cửa sổ N phút).
    const params: unknown[] = [];
    // Sự kiện đã được hậu kiểm (xác nhận là ai) rời khỏi hàng chờ.
    const conds = [`(e.event_type = 'face_stranger' OR (e.event_type = 'ivss_face_event' AND e.payload_json->>'matchState' = 'unmatched_both'))`, `NOT (e.payload_json ? 'reviewedAt')`];
    // Mặc định chỉ hàng chờ; 'dismissed' = đã đóng cảnh báo (có lý do + người đóng); 'all' = cả hai.
    const status = query.status ?? 'pending';
    if (status === 'pending') conds.push(`NOT (e.payload_json ? 'dismissedAt')`);
    else if (status === 'dismissed') conds.push(`(e.payload_json ? 'dismissedAt')`);
    if (query.from || query.to) {
      if (query.from) {
        params.push(query.from);
        conds.push(
          `e.event_time >= ($${params.length}::date)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'`,
        );
      }
      if (query.to) {
        params.push(query.to);
        conds.push(
          `e.event_time < ($${params.length}::date + 1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'`,
        );
      }
    } else {
      params.push(
        query.windowMinutes ??
          this.configService.get<number>(
            'STRANGER_ALERT_WINDOW_MINUTES',
            StrangerAlertService.DEFAULT_WINDOW_MINUTES,
          ),
      );
      conds.push(
        `e.event_time >= now() - ($${params.length} * interval '1 minute')`,
      );
    }
    if (query.deviceId) {
      params.push(filterValues(query.deviceId));
      conds.push(`(
        e.device_id = ANY($${params.length}::uuid[])
        OR e.payload_json->>'channelId' IN (
          SELECT x.mapped_channel
          FROM system_configs sc
          CROSS JOIN LATERAL jsonb_each_text(sc.config_json)
            AS x(camera_name, mapped_channel)
          JOIN iot_devices cam ON cam.id = ANY($${params.length}::uuid[])
          WHERE sc.config_key = 'hgvision.camera_channel_map'
            AND sc.is_active = true
            -- Cùng cách khớp với cột camera của danh sách (rcd bên dưới): tên camera HGVision
            -- thường nằm ở metadata_json.camera_name (vd "TMG-2"), khác mã/tên thiết bị.
            AND lower(trim(x.camera_name)) IN (
              lower(trim(cam.metadata_json->>'camera_name')),
              lower(trim(cam.device_code)),
              lower(trim(cam.device_name))
            )
        )
      )`);
    }
    const where = conds.join(' AND ');

    // SEC-02: KHÔNG select payload_json/raw_payload_sample → không lộ base64/snapshot
    // (chỉ trả id event/media để FE gọi route snapshot có phân quyền).
    const rows: StrangerRow[] = await this.dataSource.manager.query(
      `SELECT g.*,
                COALESCE(cam.camera_name, d.device_code) AS device_code,
                COALESCE(NULLIF(rcd.device_name, ''), cam.camera_name,
                         CASE WHEN d.device_type IN ('ivss_bridge', 'hgvision_bridge') THEN NULL ELSE d.device_name END) AS device_name,
                r.room_name,
                z.zone_name,
                du.full_name AS dismissed_by_name
         FROM (
           SELECT e.device_id,
                  e.payload_json->>'channelId' AS channel_id,
                  COALESCE(
                    e.payload_json->'extracted_fields'->>'stranger_id',
                    CASE
                      WHEN e.snapshot_file_id IS NOT NULL
                        THEN 'snapshot:' || e.snapshot_file_id::text
                      ELSE 'event:' || e.id::text
                    END
                  ) AS stranger_id,
                  MIN(e.event_time)                                    AS first_seen,
                  MAX(e.event_time)                                    AS last_seen,
                  COUNT(*)::int                                        AS hit_count,
                  (array_agg(e.room_id ORDER BY e.event_time DESC))[1] AS room_id,
                  (array_agg(e.payload_json->'extracted_fields'->>'similarity'
                             ORDER BY e.event_time DESC))[1]           AS similarity,
                  (array_agg(e.id ORDER BY e.event_time DESC))[1]      AS latest_event_id,
                  -- Có ảnh: đã lưu (snapshot_file_id) hoặc chỉ giữ đường dẫn HGVision (remoteImagePath).
                  (array_agg(e.id ORDER BY e.event_time DESC)
                     FILTER (WHERE (e.snapshot_file_id IS NOT NULL OR e.payload_json ? 'remoteImagePath')))[1] AS snapshot_event_id,
                  (array_agg(e.snapshot_file_id ORDER BY e.event_time DESC)
                     FILTER (WHERE e.snapshot_file_id IS NOT NULL))[1] AS snapshot_file_id,
                  (array_agg(e.payload_json->>'dismissedAt' ORDER BY e.event_time DESC)
                     FILTER (WHERE e.payload_json ? 'dismissedAt'))[1] AS dismissed_at,
                  (array_agg(e.payload_json->>'dismissedBy' ORDER BY e.event_time DESC)
                     FILTER (WHERE e.payload_json ? 'dismissedAt'))[1] AS dismissed_by,
                  (array_agg(e.payload_json->>'dismissReason' ORDER BY e.event_time DESC)
                     FILTER (WHERE e.payload_json ? 'dismissedAt'))[1] AS dismiss_reason,
                  (array_agg(e.payload_json->>'dismissNote' ORDER BY e.event_time DESC)
                     FILTER (WHERE e.payload_json ? 'dismissedAt'))[1] AS dismiss_note
             FROM iot_device_events e
            WHERE ${where}
            GROUP BY e.device_id, channel_id, stranger_id, e.snapshot_file_id
         ) g
         LEFT JOIN iot_devices d ON d.id = g.device_id
         LEFT JOIN LATERAL (
           SELECT x.camera_name
           FROM system_configs sc
           CROSS JOIN LATERAL jsonb_each_text(sc.config_json)
             AS x(camera_name, mapped_channel)
           WHERE sc.config_key = 'hgvision.camera_channel_map'
             AND sc.is_active = true
             AND x.mapped_channel = g.channel_id
           LIMIT 1
         ) cam ON true
         LEFT JOIN LATERAL (
           SELECT rd.device_name, rd.zone_id
             FROM iot_devices rd
            WHERE cam.camera_name IS NOT NULL
              AND rd.device_type NOT IN ('ivss_bridge', 'hgvision_bridge')
              AND lower(trim(cam.camera_name)) IN (lower(trim(rd.metadata_json->>'camera_name')),
                                                   lower(trim(rd.device_code)), lower(trim(rd.device_name)))
            ORDER BY (lower(trim(rd.metadata_json->>'camera_name')) = lower(trim(cam.camera_name))) DESC NULLS LAST,
                     rd.created_at
            LIMIT 1
         ) rcd ON true
         LEFT JOIN rooms r ON r.id = g.room_id
         LEFT JOIN zones z ON z.id = COALESCE(rcd.zone_id, d.zone_id)
         LEFT JOIN users du ON du.id::text = g.dismissed_by
        ORDER BY g.last_seen DESC
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset],
    );
    const totalRows: { total: number }[] = await this.dataSource.manager.query(
      // Cùng khóa gom nhóm với truy vấn danh sách (lượt không có stranger_id/ảnh lưu = 1 người/lượt).
      `SELECT COUNT(*)::int AS total FROM (
         SELECT 1 FROM iot_device_events e WHERE ${where}
          GROUP BY e.device_id,
                  e.payload_json->>'channelId',
                  COALESCE(
                    e.payload_json->'extracted_fields'->>'stranger_id',
                    CASE
                      WHEN e.snapshot_file_id IS NOT NULL
                        THEN 'snapshot:' || e.snapshot_file_id::text
                      ELSE 'event:' || e.id::text
                    END
                  ),
                  e.snapshot_file_id
       ) t`,
      params,
    );

    return {
      data: rows.map((r) => ({
        deviceId: r.device_id,
        deviceCode: r.device_code ?? null,
        deviceName: r.device_name ?? null,
        strangerId: r.stranger_id,
        roomId: r.room_id,
        roomName: r.room_name ?? null,
        zoneName: r.zone_name ?? null,
        similarity: r.similarity,
        firstSeen: r.first_seen,
        lastSeen: r.last_seen,
        hitCount: Number(r.hit_count),
        latestEventId: r.latest_event_id,
        snapshotEventId: r.snapshot_event_id ?? null,
        snapshotFileId: r.snapshot_file_id ?? null,
        dismissedAt: r.dismissed_at ?? null,
        dismissedBy: r.dismissed_by_name ?? null,
        dismissReason: r.dismiss_reason ?? null,
        dismissNote: r.dismiss_note ?? null,
      })),
      meta: {
        page,
        limit,
        total: Number(totalRows[0]?.total ?? 0),
        // [PAUSE 2026-12-09] FE hiện thông báo "đang tạm dừng ghi nhận người lạ".
        captureEnabled: this.configService.get<boolean>(
          'STRANGER_CAPTURE_ENABLED',
          false,
        ),
      },
    };
  }

  /** Các lần xuất hiện của 1 người lạ (cho modal chi tiết) — metadata + id ảnh, không payload. */
  async listSightings(
    deviceId: string,
    strangerId: string | null,
    status: 'pending' | 'dismissed' = 'pending',
  ): Promise<
    Array<{
      eventId: string;
      time: Date | string;
      similarity: string | null;
      hasSnapshot: boolean;
    }>
  > {
    const rows: {
      id: string;
      created_at: Date | string;
      similarity: string | null;
      has_snapshot: boolean;
    }[] = await this.dataSource.manager.query(
      `SELECT e.id, e.event_time AS created_at,
              e.payload_json->'extracted_fields'->>'similarity' AS similarity,
              (e.snapshot_file_id IS NOT NULL OR e.payload_json ? 'remoteImagePath') AS has_snapshot
         FROM iot_device_events e
        WHERE (e.event_type = 'face_stranger' OR (e.event_type = 'ivss_face_event' AND e.payload_json->>'matchState' = 'unmatched_both'))
          AND NOT (e.payload_json ? 'reviewedAt')
          AND ${status === 'dismissed' ? '' : 'NOT '}(e.payload_json ? 'dismissedAt')
          AND e.device_id = $1
          AND (
              ($2 LIKE 'snapshot:%'
                AND e.snapshot_file_id = substring($2 from 10)::uuid)
              OR
              ($2 LIKE 'event:%'
                AND e.id = substring($2 from 7)::uuid)
              OR
              ($2 NOT LIKE 'snapshot:%'
                AND $2 NOT LIKE 'event:%'
                AND (e.payload_json->'extracted_fields'->>'stranger_id')
                    IS NOT DISTINCT FROM $2)
            )
        ORDER BY e.event_time DESC
        LIMIT 100`,
      [deviceId, strangerId],
    );
    return rows.map((r) => ({
      eventId: r.id,
      time: r.created_at,
      similarity: r.similarity,
      hasSnapshot: r.has_snapshot,
    }));
  }

  /** Role thấy mọi người; role khác (vd. MANAGER) chỉ được xác nhận người cùng phòng ban/cấp dưới trực tiếp. */
  private static readonly FULL_SCOPE_ROLES = ['SYSTEM_ADMIN', 'ADMIN', 'BUSINESS_ADMIN'];

  /**
   * Các cuộc họp có thể gán cho một sự kiện người lạ: cùng phòng (nếu event biết phòng),
   * đang diễn ra hoặc sát thời điểm event (±60 phút quanh [start, end]).
   */
  async listCandidateMeetings(eventId: string): Promise<
    Array<{ id: string; title: string; startTime: Date | string; endTime: Date | string; roomName: string | null }>
  > {
    const events: { room_id: string | null; created_at: Date | string }[] =
      await this.dataSource.manager.query(
        `SELECT COALESCE(e.room_id, d.room_id) AS room_id, e.event_time AS created_at
           FROM iot_device_events e LEFT JOIN iot_devices d ON d.id = e.device_id
          WHERE e.id = $1 AND (e.event_type = 'face_stranger' OR (e.event_type = 'ivss_face_event' AND e.payload_json->>'matchState' = 'unmatched_both')) LIMIT 1`,
        [eventId],
      );
    if (events.length === 0) throw new NotFoundException('Không tìm thấy sự kiện người lạ.');
    const rows: {
      id: string;
      title: string;
      start_time: Date | string;
      end_time: Date | string;
      room_name: string | null;
    }[] = await this.dataSource.manager.query(
      `SELECT m.id, m.title, m.start_time, m.end_time, r.room_name
         FROM meetings m LEFT JOIN rooms r ON r.id = m.room_id
        WHERE ($1::uuid IS NULL OR m.room_id = $1::uuid)
          AND m.deleted_at IS NULL
          AND m.status NOT IN ('cancelled', 'rejected', 'draft')
          AND $2::timestamptz BETWEEN m.start_time - interval '60 minutes'
                                  AND COALESCE(m.actual_end_time, m.end_time) + interval '60 minutes'
        ORDER BY m.start_time DESC LIMIT 20`,
      [events[0].room_id, events[0].created_at],
    );
    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      startTime: r.start_time,
      endTime: r.end_time,
      roomName: r.room_name,
    }));
  }

  /**
   * Hậu kiểm: xác nhận các sự kiện người lạ thực ra là `userId`. Đánh dấu reviewedAt/By/UserId trong
   * payload (event rời hàng chờ người lạ) và ghi audit. Việc gán điểm danh vào buổi họp do FE gọi
   * API điểm danh thủ công hiện có (đã kiểm tra quyền chủ trì/participant) TRƯỚC khi gọi hàm này.
   */
  async review(
    dto: ReviewStrangerDto,
    actorId: string,
  ): Promise<{ reviewed: number; userId: string; fullName: string | null }> {
    const users: { id: string; full_name: string | null }[] =
      await this.dataSource.manager.query(
        `SELECT id, full_name FROM users WHERE id = $1 AND deleted_at IS NULL LIMIT 1`,
        [dto.userId],
      );
    if (users.length === 0) throw new NotFoundException('Không tìm thấy người dùng được xác nhận.');
    await this.assertCanReviewUser(actorId, dto.userId);

    const updated: { id: string }[] = await this.dataSource.manager.query(
      `UPDATE iot_device_events
          SET payload_json = COALESCE(payload_json, '{}'::jsonb) || jsonb_build_object(
                'reviewedAt', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
                'reviewedBy', $2::text,
                'reviewedUserId', $3::text,
                'reviewedMeetingId', $4::text,
                'reviewNote', $5::text)
        WHERE id = ANY($1::uuid[])
          AND event_type = 'face_stranger'
          AND NOT (COALESCE(payload_json, '{}'::jsonb) ? 'reviewedAt')
        RETURNING id`,
      [dto.eventIds, actorId, dto.userId, dto.meetingId ?? null, dto.note ?? null],
    );
    if (updated.length === 0) {
      throw new NotFoundException('Không có sự kiện người lạ nào cần xác nhận (đã được xử lý hoặc không tồn tại).');
    }

    try {
      await this.dataSource.manager.query(
        `INSERT INTO audit_logs (user_id, action_type, entity_type, entity_id, severity, metadata_json)
         VALUES ($1, 'face.stranger.review', 'user', $2, 'info', $3)`,
        [
          actorId,
          dto.userId,
          JSON.stringify({ eventIds: updated.map((r) => r.id), meetingId: dto.meetingId ?? null, note: dto.note ?? null }),
        ],
      );
    } catch (e) {
      this.logger.warn(`Không ghi được audit face.stranger.review: ${e instanceof Error ? e.message : 'unknown'}`);
    }
    return { reviewed: updated.length, userId: dto.userId, fullName: users[0].full_name };
  }

  /**
   * Đóng cảnh báo người lạ (thay cho "Bỏ qua" cục bộ): bắt buộc lý do, lưu người đóng + audit.
   * Chỉ đóng event còn chờ (chưa hậu kiểm, chưa đóng). Có thể mở lại.
   */
  async dismiss(dto: DismissStrangerDto, actorId: string): Promise<{ dismissed: number }> {
    const note = dto.note?.trim() || null;
    if (dto.reason === 'other' && (!note || note.length < 5)) {
      throw new BadRequestException({
        code: 'DISMISS_NOTE_REQUIRED',
        message: 'Lý do "Khác" cần ghi chú rõ (ít nhất 5 ký tự).',
      });
    }
    const updated: { id: string }[] = await this.dataSource.manager.query(
      `UPDATE iot_device_events
          SET payload_json = COALESCE(payload_json, '{}'::jsonb) || jsonb_build_object(
                'dismissedAt', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
                'dismissedBy', $2::text,
                'dismissReason', $3::text,
                'dismissNote', $4::text)
        WHERE id = ANY($1::uuid[])
          AND event_type = 'face_stranger'
          AND NOT (COALESCE(payload_json, '{}'::jsonb) ? 'reviewedAt')
          AND NOT (COALESCE(payload_json, '{}'::jsonb) ? 'dismissedAt')
        RETURNING id`,
      [dto.eventIds, actorId, dto.reason, note],
    );
    if (updated.length === 0) {
      throw new NotFoundException('Không có sự kiện người lạ nào cần đóng (đã được xử lý hoặc không tồn tại).');
    }
    await this.auditStranger(actorId, 'face.stranger.dismiss', updated.map((r) => r.id), { reason: dto.reason, note });
    return { dismissed: updated.length };
  }

  /** Mở lại các sự kiện đã đóng → quay về hàng chờ. */
  async reopen(dto: ReopenStrangerDto, actorId: string): Promise<{ reopened: number }> {
    const updated: { id: string }[] = await this.dataSource.manager.query(
      `UPDATE iot_device_events
          SET payload_json = payload_json - 'dismissedAt' - 'dismissedBy' - 'dismissReason' - 'dismissNote'
        WHERE id = ANY($1::uuid[])
          AND event_type = 'face_stranger'
          AND payload_json ? 'dismissedAt'
          AND NOT (payload_json ? 'reviewedAt')
        RETURNING id`,
      [dto.eventIds],
    );
    if (updated.length === 0) {
      throw new NotFoundException('Không có sự kiện nào đang ở trạng thái đã đóng.');
    }
    await this.auditStranger(actorId, 'face.stranger.reopen', updated.map((r) => r.id), {});
    return { reopened: updated.length };
  }

  private async auditStranger(
    actorId: string,
    action: string,
    eventIds: string[],
    extra: Record<string, unknown>,
  ): Promise<void> {
    try {
      await this.dataSource.manager.query(
        `INSERT INTO audit_logs (user_id, action_type, entity_type, entity_id, severity, metadata_json)
         VALUES ($1, $2, 'iot_device_event', $3, 'info', $4)`,
        [actorId, action, eventIds[0], JSON.stringify({ eventIds, ...extra })],
      );
    } catch (e) {
      this.logger.warn(`Không ghi được audit ${action}: ${e instanceof Error ? e.message : 'unknown'}`);
    }
  }

  private async assertCanReviewUser(actorId: string, targetUserId: string): Promise<void> {
    const roles: { role_code: string }[] = await this.dataSource.manager.query(
      `SELECT r.role_code FROM user_roles ur JOIN roles r ON r.id = ur.role_id
        WHERE ur.user_id = $1 AND ur.is_active = true AND r.is_active = true`,
      [actorId],
    );
    if (roles.some((r) => StrangerAlertService.FULL_SCOPE_ROLES.includes(r.role_code))) return;
    const scoped: unknown[] = await this.dataSource.manager.query(
      `SELECT 1 FROM users t JOIN users c ON c.id = $1
        WHERE t.id = $2 AND t.deleted_at IS NULL
          AND (t.direct_manager_id = c.id
               OR (c.department_id IS NOT NULL AND t.department_id = c.department_id))`,
      [actorId, targetUserId],
    );
    if (scoped.length === 0) {
      throw new ForbiddenException('Bạn chỉ được xác nhận người thuộc phòng ban của mình.');
    }
  }
}
