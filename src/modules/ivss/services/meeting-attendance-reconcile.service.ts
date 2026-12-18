import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import { getAttendanceLateGraceMinutes } from '../../attendance/utils/get-late-grace-minutes.util.js';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEFAULT_LOOKBACK_HOURS = 48;
const DEFAULT_EARLY_MINUTES = 15;

interface MeetingRow {
  id: string;
  room_id: string;
  start_time: Date | string;
  effective_end: Date | string;
}

interface SightingRow {
  user_id: string;
  first_at: Date | string;
  last_at: Date | string;
  device_id: string | null;
}

/**
 * Điểm danh cuộc họp TRUY XUẤT TỪ HÀNH TRÌNH.
 *
 * Camera đặt ở hành lang trước cửa phòng, nên "có mặt" = trong khung giờ họp (cho phép vào
 * sớm `attendance.early_checkin_minutes`), người được mời xuất hiện ở camera gắn phòng đó.
 *
 * Luồng trực tiếp (IvssPresenceIngestionService.recordMeetingAttendance) chỉ chạy ĐÚNG lúc
 * nhận event và bỏ qua cuộc họp đã `completed` ⇒ lượt nhận diện đến muộn (HGVision định danh
 * muộn, quét lại lịch sử, BE tắt) không bao giờ được điểm danh. Job này đối soát lại mỗi
 * 5 phút cho các cuộc họp trong DEFAULT_LOOKBACK_HOURS giờ, idempotent:
 * - chỉ TẠO bản ghi khi người đó chưa có bản ghi nào cho cuộc họp;
 * - bản ghi đã có (camera trực tiếp / sửa tay / có lý do) giữ nguyên trạng thái, chỉ nới
 *   first/last_detected_at.
 *
 * Camera ↔ phòng: `ivss.channel_room_map` (cùng nguồn luồng trực tiếp) + phòng phụ
 * `iot_devices.metadata_json.served_room_ids` của camera gắn phòng chính.
 */
@Injectable()
export class MeetingAttendanceReconcileService {
  private readonly logger = new Logger(MeetingAttendanceReconcileService.name);
  private running = false;

  constructor(
    private readonly dataSource: DataSource,
    private readonly configService: ConfigService,
  ) {}

  @Cron(CronExpression.EVERY_5_MINUTES, {
    name: 'meeting-attendance-reconcile',
  })
  async scheduled(): Promise<void> {
    if (
      !this.flag('SCHEDULER_ENABLED', true) ||
      !this.flag('MEETING_ATTENDANCE_RECONCILE_ENABLED', true)
    ) {
      return;
    }
    if (this.running) return;
    this.running = true;
    try {
      const r = await this.reconcile();
      if (r.created > 0) {
        this.logger.log(
          `Đối soát điểm danh họp: ${r.meetings} cuộc họp, tạo ${r.created} bản ghi.`,
        );
      }
    } catch (e) {
      this.logger.error(
        `Đối soát điểm danh họp lỗi: ${e instanceof Error ? e.message : 'unknown'}`,
      );
    } finally {
      this.running = false;
    }
  }

  async reconcile(
    lookbackHours = Number(
      this.configService.get<number>(
        'MEETING_ATTENDANCE_RECONCILE_LOOKBACK_HOURS',
        DEFAULT_LOOKBACK_HOURS,
      ),
    ) || DEFAULT_LOOKBACK_HOURS,
  ): Promise<{ meetings: number; created: number }> {
    const m = this.dataSource.manager;
    const roomChannels = await this.getRoomChannels();
    if (roomChannels.size === 0) return { meetings: 0, created: 0 };

    const earlyMin = await this.getEarlyCheckinMinutes();
    const grace = await getAttendanceLateGraceMinutes(m, this.configService);

    const meetings: MeetingRow[] = await m.query(
      `SELECT m.id, m.room_id, m.start_time,
              COALESCE(m.actual_end_time, m.end_time) AS effective_end
         FROM meetings m
        WHERE m.deleted_at IS NULL
          AND m.room_id IS NOT NULL
          AND m.status <> 'cancelled'
          AND COALESCE(m.attendance_enabled, true) = true
          AND m.start_time - ($1 * interval '1 minute') <= now()
          AND COALESCE(m.actual_end_time, m.end_time) >= now() - ($2 * interval '1 hour')
        ORDER BY m.start_time`,
      [earlyMin, lookbackHours],
    );

    let scanned = 0;
    let created = 0;
    for (const mt of meetings) {
      const channels = roomChannels.get(mt.room_id);
      if (!channels?.length) continue;
      scanned++;
      created += await this.reconcileMeeting(mt, channels, earlyMin, grace);
    }
    return { meetings: scanned, created };
  }

  private async reconcileMeeting(
    mt: MeetingRow,
    channels: string[],
    earlyMin: number,
    grace: number,
  ): Promise<number> {
    const m = this.dataSource.manager;
    const start = new Date(mt.start_time);
    const end = new Date(mt.effective_end);

    // Lượt thấy trong cửa sổ VÀO SỚM mà lúc đó phòng đang có cuộc họp khác ⇒ thuộc cuộc họp
    // đang diễn ra (mirror resolveMeeting ưu tiên cuộc họp đã bắt đầu), không tính cho cuộc sau.
    const sightings: SightingRow[] = await m.query(
      `SELECT mp.user_id::text AS user_id,
              min(e.event_time) AS first_at,
              max(e.event_time) AS last_at,
              (array_agg(e.device_id ORDER BY e.event_time))[1] AS device_id
         FROM meeting_participants mp
         JOIN iot_device_events e
           ON e.payload_json->>'userId' = mp.user_id::text
          AND e.event_type = 'ivss_face_event'
          AND e.event_time BETWEEN $2::timestamptz - ($4 * interval '1 minute') AND $3::timestamptz
          AND e.payload_json->>'channelId' = ANY($5::text[])
        WHERE mp.meeting_id = $1
          AND NOT EXISTS (
            SELECT 1 FROM meetings o
             WHERE o.room_id = $6 AND o.id <> $1
               AND o.deleted_at IS NULL AND o.status <> 'cancelled'
               AND e.event_time < $2::timestamptz
               AND e.event_time >= o.start_time
               AND e.event_time <= COALESCE(o.actual_end_time, o.end_time))
        GROUP BY mp.user_id`,
      [mt.id, start, end, earlyMin, channels, mt.room_id],
    );

    let created = 0;
    for (const s of sightings) {
      const firstAt = new Date(s.first_at);
      const lastAt = new Date(s.last_at);
      const existing: Array<{ id: string }> = await m.query(
        `SELECT id FROM attendance_records WHERE meeting_id = $1 AND user_id = $2 LIMIT 1`,
        [mt.id, s.user_id],
      );
      if (existing[0]?.id) {
        await m.query(
          `UPDATE attendance_records
              SET first_detected_at = LEAST(COALESCE(first_detected_at, $2), $2),
                  last_detected_at = GREATEST(COALESCE(last_detected_at, $3), $3),
                  updated_at = now()
            WHERE id = $1`,
          [existing[0].id, firstAt, lastAt],
        );
        continue;
      }

      const isLate = firstAt.getTime() > start.getTime() + grace * 60_000;
      const lateMinutes = isLate
        ? Math.max(
            0,
            Math.round((firstAt.getTime() - start.getTime()) / 60_000),
          )
        : 0;
      const inserted: Array<{ id: string }> = await m.query(
        `INSERT INTO attendance_records
           (meeting_id, user_id, check_in_method, attendance_source,
            check_in_time, first_detected_at, last_detected_at,
            is_present, is_late, late_minutes, attendance_status)
         SELECT $1::uuid, $2::uuid, 'door_camera', 'camera', $3::timestamptz, $3::timestamptz,
                $7::timestamptz, true, $4::boolean, $5::int, $6::varchar
          WHERE NOT EXISTS (
            SELECT 1 FROM attendance_records WHERE meeting_id = $1::uuid AND user_id = $2::uuid)
         RETURNING id`,
        [
          mt.id,
          s.user_id,
          firstAt,
          isLate,
          lateMinutes,
          isLate ? 'late' : 'present',
          lastAt,
        ],
      );
      const recordId = inserted[0]?.id;
      if (!recordId) continue;
      created++;
      await m.query(
        `INSERT INTO attendance_events
           (meeting_id, attendance_record_id, user_id, room_id, device_id,
            event_type, event_time, source_type)
         VALUES ($1,$2,$3,$4,$5,'check_in',$6,'camera')`,
        [mt.id, recordId, s.user_id, mt.room_id, s.device_id, firstAt],
      );
    }
    return created;
  }

  /** roomId → danh sách channelId (chuỗi) của camera gắn phòng đó (kể cả phòng phụ). */
  private async getRoomChannels(): Promise<Map<string, string[]>> {
    const m = this.dataSource.manager;
    const rows: Array<{ config_json: unknown }> = await m.query(
      `SELECT config_json FROM system_configs
        WHERE config_key = 'ivss.channel_room_map' AND is_active = true LIMIT 1`,
    );
    const map = new Map<string, Set<string>>();
    const add = (roomId: string, ch: string) => {
      if (!map.has(roomId)) map.set(roomId, new Set());
      map.get(roomId)!.add(ch);
    };
    const raw = rows[0]?.config_json;
    if (raw && typeof raw === 'object') {
      for (const [ch, roomId] of Object.entries(
        raw as Record<string, unknown>,
      )) {
        if (typeof roomId === 'string' && UUID_RE.test(roomId)) add(roomId, ch);
      }
    }

    // Camera kiêm phòng phụ: kênh của phòng chính cũng phục vụ các phòng trong served_room_ids.
    const served: Array<{ room_id: string; served_room_ids: unknown }> =
      await m.query(
        `SELECT room_id::text AS room_id, metadata_json->'served_room_ids' AS served_room_ids
         FROM iot_devices
        WHERE room_id IS NOT NULL
          AND jsonb_typeof(metadata_json->'served_room_ids') = 'array'`,
      );
    for (const d of served) {
      const chs = map.get(d.room_id);
      if (!chs || !Array.isArray(d.served_room_ids)) continue;
      for (const extra of d.served_room_ids) {
        if (typeof extra === 'string' && UUID_RE.test(extra)) {
          for (const ch of chs) add(extra, ch);
        }
      }
    }

    return new Map([...map].map(([k, v]) => [k, [...v]]));
  }

  private async getEarlyCheckinMinutes(): Promise<number> {
    try {
      const rows: Array<{ config_value: string | null }> =
        await this.dataSource.manager.query(
          `SELECT config_value FROM system_configs
            WHERE config_key = 'attendance.early_checkin_minutes' AND is_active = true LIMIT 1`,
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
    return DEFAULT_EARLY_MINUTES;
  }

  private flag(key: string, def: boolean): boolean {
    const v = this.configService.get<unknown>(key, def);
    return v === true || v === 'true';
  }
}
