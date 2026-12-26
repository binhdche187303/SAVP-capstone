import { Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { returnedRows } from '../../common/utils/pg-result.util.js';
import { loadRoomChannels } from '../ivss/utils/room-channels.util.js';
import {
  NotificationChannel,
  NotificationType,
} from '../notifications/entities/notification.entity.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { EmptyRoomAlertConfigService } from './empty-room-alert-config.service.js';

export const EMPTY_ROOM_EVENT = 'empty_room_alert';
const EARLY_CHECKIN_KEY = 'attendance.early_checkin_minutes';
const DEFAULT_EARLY_MINUTES = 15;

type CheckResult = 'alert' | 'insufficient_data';

interface MeetingRow {
  id: string;
  title: string;
  room_id: string;
  room_name: string;
  start_time: Date;
  has_kiosk: boolean;
  devices_online: boolean;
}

interface OpenRow {
  id: string;
  meeting_id: string;
  room_id: string | null;
  start_time: Date;
  notification_id: string | null;
  schedule_changed: boolean;
  ended: boolean;
}

export interface EmptyRoomScanResult {
  scanned: number;
  alerted: number;
  insufficient: number;
  closed: number;
}

/**
 * Cảnh báo "phòng chưa có người" cho lịch VPĐT.
 *
 * SAVP chỉ đọc lịch VPĐT, nên ở đây KHÔNG thu hồi phòng, KHÔNG kết thúc cuộc họp, KHÔNG trừ điểm —
 * chỉ báo cho chủ trì và thư ký. Mỗi (cuộc họp, giờ bắt đầu, phòng) có tối đa 1 dòng meeting_events
 * 'empty_room_alert'; VPĐT dời giờ hoặc đổi phòng thì được xét lại từ đầu.
 *
 * "Có người" = đã có điểm danh hợp lệ (camera, kiosk, tay) hoặc camera của phòng nhận ra người dự.
 * Không tính người ngoài danh sách vì nhiều camera phòng là camera hành lang, thấy cả người đi ngang.
 */
@Injectable()
export class EmptyRoomAlertService {
  private readonly logger = new Logger(EmptyRoomAlertService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly config: EmptyRoomAlertConfigService,
    private readonly notifications: NotificationsService,
  ) {}

  async scan(): Promise<EmptyRoomScanResult | null> {
    const { enabled, thresholdMinutes } = await this.config.get();
    if (!enabled) return null;

    const channelsByRoom = await loadRoomChannels(this.dataSource.manager);
    const earlyMinutes = await this.earlyMinutes();
    const closed = await this.closeOpenAlerts(channelsByRoom, earlyMinutes);

    const result: EmptyRoomScanResult = {
      scanned: 0,
      alerted: 0,
      insufficient: 0,
      closed,
    };
    for (const m of await this.findDueMeetings(thresholdMinutes)) {
      const channels = channelsByRoom.get(m.room_id) ?? [];
      // Phòng không có camera lẫn kiosk: không có gì để kết luận, không xét.
      if (channels.length === 0 && !m.has_kiosk) continue;
      result.scanned++;
      try {
        if (await this.hasAttendee(m.id, m.start_time, channels, earlyMinutes))
          continue;
        if (!m.devices_online) {
          if (await this.record(m, 'insufficient_data')) result.insufficient++;
        } else if (await this.alert(m, thresholdMinutes)) {
          result.alerted++;
        }
      } catch (e) {
        this.logger.error(`Phòng chưa có người, họp ${m.id}: ${errMsg(e)}`);
      }
    }
    return result;
  }

  private async earlyMinutes(): Promise<number> {
    const rows: Array<{ config_value: string | null }> =
      await this.dataSource.query(
        `SELECT config_value FROM system_configs WHERE config_key = $1 AND is_active = true LIMIT 1`,
        [EARLY_CHECKIN_KEY],
      );
    const raw = rows[0]?.config_value;
    const n = raw == null || raw === '' ? NaN : Number(raw);
    return Number.isInteger(n) && n >= 0 ? n : DEFAULT_EARLY_MINUTES;
  }

  /**
   * Họp VPĐT đang diễn ra, quá ngưỡng, có danh sách dự, chưa báo cho đúng giờ + phòng này.
   * Camera chỉ được coi là hoạt động khi còn kết nối VÀ 30 phút qua có sự kiện khuôn mặt ở bất kỳ đâu
   * (máy chủ nhận diện ngừng gửi thì mọi phòng đều trông như trống).
   */
  private findDueMeetings(thresholdMinutes: number): Promise<MeetingRow[]> {
    return this.dataSource.query(
      `SELECT m.id, m.title, m.room_id::text AS room_id, r.room_name, m.start_time,
              EXISTS (SELECT 1 FROM attendance_kiosks k
                       WHERE k.room_id = m.room_id AND k.revoked_at IS NULL
                         AND k.device_hash IS NOT NULL) AS has_kiosk,
              (EXISTS (SELECT 1 FROM attendance_kiosks k
                        WHERE k.room_id = m.room_id AND k.revoked_at IS NULL
                          AND k.last_seen_at > now() - interval '5 minutes')
               OR (EXISTS (SELECT 1 FROM iot_devices d
                            WHERE d.status = 'online'
                              AND d.device_type IN ('ip_camera','security_camera','door_camera','room_camera')
                              AND (d.room_id = m.room_id
                                   OR (jsonb_typeof(d.metadata_json->'served_room_ids') = 'array'
                                       AND d.metadata_json->'served_room_ids' @> to_jsonb(m.room_id::text))))
                   AND EXISTS (SELECT 1 FROM iot_device_events e
                                WHERE e.event_type = 'ivss_face_event'
                                  AND e.event_time > now() - interval '30 minutes'))) AS devices_online
         FROM meetings m
         JOIN rooms r ON r.id = m.room_id AND r.deleted_at IS NULL
        WHERE m.external_source = 'VPDT' AND m.deleted_at IS NULL
          AND m.status IN ('scheduled', 'in_progress')
          AND m.attendance_enabled = true
          AND m.start_time + make_interval(mins => $1::int) <= now()
          AND m.end_time > now()
          AND EXISTS (SELECT 1 FROM meeting_participants mp WHERE mp.meeting_id = m.id)
          AND NOT EXISTS (
                SELECT 1 FROM meeting_events me
                 WHERE me.meeting_id = m.id AND me.event_type = '${EMPTY_ROOM_EVENT}'
                   AND me.metadata_json->>'result' = 'alert'
                   AND (me.metadata_json->>'startTime')::timestamptz = m.start_time
                   AND me.metadata_json->>'roomId' = m.room_id::text)
        ORDER BY m.start_time`,
      [thresholdMinutes],
    );
  }

  private async hasAttendee(
    meetingId: string,
    startTime: Date,
    channels: string[],
    earlyMinutes: number,
  ): Promise<boolean> {
    const rows: Array<{ present: boolean }> = await this.dataSource.query(
      `SELECT (EXISTS (SELECT 1 FROM attendance_records ar
                        WHERE ar.meeting_id = $1 AND ar.attendance_status <> 'invalidated'
                          AND (ar.is_present = true OR ar.check_in_time IS NOT NULL))
               OR EXISTS (SELECT 1 FROM iot_device_events e
                           WHERE e.event_type = 'ivss_face_event'
                             AND e.event_time >= $2::timestamptz - make_interval(mins => $4::int)
                             AND e.event_time <= now()
                             AND e.payload_json->>'channelId' = ANY($3::text[])
                             AND e.payload_json->>'userId' IN (
                                   SELECT mp.user_id::text FROM meeting_participants mp WHERE mp.meeting_id = $1
                                   UNION
                                   SELECT m.organizer_id::text FROM meetings m WHERE m.id = $1))
              ) AS present`,
      [meetingId, startTime, channels, earlyMinutes],
    );
    return rows[0]?.present === true;
  }

  /** Ghi 1 dòng cho (cuộc họp, giờ bắt đầu, phòng); null nếu đã có dòng cùng kết quả. */
  private async record(
    m: MeetingRow,
    result: CheckResult,
  ): Promise<string | null> {
    const rows: Array<{ id: string }> = await this.dataSource.query(
      `INSERT INTO meeting_events (meeting_id, event_type, source_type, description, metadata_json)
       SELECT $1::uuid, '${EMPTY_ROOM_EVENT}', 'scheduler', $2::text,
              jsonb_build_object('result', $3::text, 'roomId', $4::text, 'startTime', $5::timestamptz)
        WHERE NOT EXISTS (
              SELECT 1 FROM meeting_events me
               WHERE me.meeting_id = $1::uuid AND me.event_type = '${EMPTY_ROOM_EVENT}'
                 AND me.metadata_json->>'result' = $3::text
                 AND me.metadata_json->>'roomId' = $4::text
                 AND (me.metadata_json->>'startTime')::timestamptz = $5::timestamptz)
       RETURNING id`,
      [
        m.id,
        result === 'alert'
          ? 'Phòng chưa có người'
          : 'Không đủ dữ liệu: thiết bị của phòng mất kết nối',
        result,
        m.room_id,
        m.start_time,
      ],
    );
    return rows[0]?.id ?? null;
  }

  private async alert(m: MeetingRow, minutes: number): Promise<boolean> {
    const recipientUserIds = await this.recipients(m.id);
    if (recipientUserIds.length === 0) {
      this.logger.warn(`Họp ${m.id}: không có người nhận cảnh báo.`);
      return false;
    }
    const eventId = await this.record(m, 'alert');
    if (!eventId) return false;
    try {
      const n = await this.notifications.createNotification({
        notificationType: NotificationType.EMPTY_ROOM_ALERT,
        channel: NotificationChannel.IN_APP,
        subject: `Phòng chưa có người: ${m.room_name}`.slice(0, 255),
        content:
          `Cuộc họp "${m.title}" đã qua giờ bắt đầu ${minutes} phút nhưng chưa ghi nhận người dự nào tại ${m.room_name}. ` +
          'Nếu cần hủy hoặc dời lịch, vui lòng thực hiện trên Văn phòng điện tử.',
        recipientScope: 'user_list',
        recipientUserIds,
        relatedEntityType: 'meeting',
        relatedEntityId: m.id,
        payloadJson: { meetingId: m.id, roomId: m.room_id, eventId },
      });
      await this.dataSource.query(
        `UPDATE meeting_events SET metadata_json = metadata_json || jsonb_build_object('notificationId', $2::text)
          WHERE id = $1`,
        [eventId, n.id],
      );
    } catch (e) {
      // Chưa báo được cho ai: bỏ dòng đã ghi để phút sau thử lại.
      await this.dataSource.query(`DELETE FROM meeting_events WHERE id = $1`, [
        eventId,
      ]);
      throw e;
    }
    return true;
  }

  /** Chủ trì + thư ký; chủ trì VPĐT không khớp tài khoản nào thì gửi quản trị hệ thống. */
  private async recipients(meetingId: string): Promise<string[]> {
    const rows: Array<{ id: string }> = await this.dataSource.query(
      `WITH chair AS (
         SELECT u.id FROM meetings m JOIN users u ON u.id IN (m.organizer_id, m.host_id)
          WHERE m.id = $1 AND u.deleted_at IS NULL AND u.account_status = 'active'
            AND COALESCE(u.employee_code, '') NOT LIKE 'SYS.%'
       ), secretary AS (
         SELECT u.id FROM users u
          WHERE u.deleted_at IS NULL AND u.account_status = 'active'
            AND (u.id = (SELECT secretary_id FROM meetings WHERE id = $1)
                 OR u.id IN (SELECT user_id FROM meeting_participants
                              WHERE meeting_id = $1 AND participant_role = 'note_taker'))
       ), admins AS (
         SELECT u.id FROM users u
           JOIN user_roles ur ON ur.user_id = u.id AND ur.is_active = true
                             AND (ur.expired_at IS NULL OR ur.expired_at > now())
           JOIN roles r ON r.id = ur.role_id AND r.role_code = 'SYSTEM_ADMIN'
          WHERE u.deleted_at IS NULL AND u.account_status = 'active'
            AND NOT EXISTS (SELECT 1 FROM chair)
       )
       SELECT id::text AS id FROM chair UNION SELECT id::text FROM secretary UNION SELECT id::text FROM admins`,
      [meetingId],
    );
    return rows.map((r) => r.id);
  }

  /** Đóng cảnh báo khi có người đến, lịch VPĐT thay đổi, hoặc cuộc họp đã hết giờ. */
  private async closeOpenAlerts(
    channelsByRoom: Map<string, string[]>,
    earlyMinutes: number,
  ): Promise<number> {
    const open: OpenRow[] = await this.dataSource.query(
      `SELECT me.id, me.meeting_id, me.metadata_json->>'roomId' AS room_id, m.start_time,
              me.metadata_json->>'notificationId' AS notification_id,
              (m.status = 'cancelled' OR m.deleted_at IS NOT NULL
               OR m.start_time <> (me.metadata_json->>'startTime')::timestamptz
               OR m.room_id::text IS DISTINCT FROM me.metadata_json->>'roomId') AS schedule_changed,
              (m.end_time <= now() OR m.status = 'completed') AS ended
         FROM meeting_events me JOIN meetings m ON m.id = me.meeting_id
        WHERE me.event_type = '${EMPTY_ROOM_EVENT}'
          AND me.metadata_json->>'result' = 'alert'
          AND me.metadata_json->>'closedAt' IS NULL`,
    );
    let closed = 0;
    for (const a of open) {
      try {
        let reason: string;
        let note: string;
        if (a.schedule_changed) {
          reason = 'schedule_changed';
          note = 'Lịch đã thay đổi trên Văn phòng điện tử.';
        } else if (
          await this.hasAttendee(
            a.meeting_id,
            a.start_time,
            channelsByRoom.get(a.room_id ?? '') ?? [],
            earlyMinutes,
          )
        ) {
          reason = 'occupied';
          note = 'Đã ghi nhận người dự.';
        } else if (a.ended) {
          reason = 'ended_empty';
          note = 'Cuộc họp đã hết giờ, không ghi nhận người dự nào.';
        } else continue;
        await this.close(a, reason, note);
        closed++;
      } catch (e) {
        this.logger.error(`Đóng cảnh báo phòng ${a.id}: ${errMsg(e)}`);
      }
    }
    return closed;
  }

  private async close(a: OpenRow, reason: string, note: string): Promise<void> {
    await this.dataSource.transaction(async (m) => {
      const rows = returnedRows(
        await m.query(
          `UPDATE meeting_events
              SET metadata_json = metadata_json || jsonb_build_object('closedAt', now(), 'closeReason', $2::text)
            WHERE id = $1 AND metadata_json->>'closedAt' IS NULL RETURNING id`,
          [a.id, reason],
        ),
      );
      if (rows.length === 0 || !a.notification_id) return;
      await m.query(
        `UPDATE notifications SET content = content || E'\\n' || $2::text WHERE id = $1`,
        [a.notification_id, `Đã đóng: ${note}`],
      );
    });
  }
}

const errMsg = (e: unknown): string =>
  e instanceof Error ? e.message : 'unknown';
