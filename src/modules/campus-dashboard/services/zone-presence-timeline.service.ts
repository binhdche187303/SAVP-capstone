import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  FACE_EVENT_TYPE,
  KNOWN_FACE_SQL,
  STRANGER_FACE_SQL,
} from '../../ivss/utils/face-event.sql.js';
import type { ZoneTimelineResponseDto } from '../dto/zone-timeline-response.dto.js';

const MAX_RANGE_MS = 366 * 24 * 60 * 60 * 1000;
const RECENT_LIMIT = 30;
export type TimelineStatus = 'matched' | 'stranger';

/**
 * ZonePresenceTimelineService (ZPT-001 / UC-119) — lượt xuất hiện theo giờ của một khu vực.
 *
 * Đọc CÙNG nguồn với tab "Nhật ký ra/vào" (`iot_device_events.zone_id`): mọi loại khu vực, kể cả cổng,
 * hiện cùng một kiểu và số ở hai tab khớp nhau. Không dùng `zone_presence_events`: bảng đó trộn lượt
 * nhận diện với lượt đếm đầu người và không có dữ liệu nhận diện của cổng.
 *
 * Camera chỉ báo khi THẤY người, không báo khi người đó rời khung hình, nên không tính được thời gian ở lại.
 */
@Injectable()
export class ZonePresenceTimelineService {
  constructor(private readonly dataSource: DataSource) {}

  async getTimeline(
    zoneId: string,
    from: Date,
    to: Date,
    userId?: string,
    status?: TimelineStatus,
  ): Promise<ZoneTimelineResponseDto> {
    if (to.getTime() - from.getTime() > MAX_RANGE_MS) {
      throw new BadRequestException({
        code: 'INVALID_TIMELINE_RANGE',
        message: 'Khoảng thời gian tối đa 1 năm',
      });
    }
    const zones: unknown[] = await this.dataSource.query(
      `SELECT 1 FROM zones WHERE id = $1 AND deleted_at IS NULL`,
      [zoneId],
    );
    if (!zones.length) {
      throw new NotFoundException({
        code: 'ZONE_NOT_FOUND',
        message: 'Không tìm thấy khu vực',
      });
    }

    const params: unknown[] = [zoneId, from, to];
    if (userId) params.push(userId);
    const source = `
         FROM iot_device_events e
        WHERE e.event_type = '${FACE_EVENT_TYPE}' AND e.zone_id = $1
          AND e.event_time BETWEEN $2 AND $3${userId ? ` AND e.payload_json->>'userId' = $4` : ''}`;

    const rows: Array<{ hour: number; matched: string; stranger: string }> =
      await this.dataSource.query(
        `SELECT EXTRACT(HOUR FROM e.event_time AT TIME ZONE 'Asia/Ho_Chi_Minh')::int AS hour,
              COUNT(*) FILTER (WHERE ${KNOWN_FACE_SQL})::text AS matched,
              COUNT(*) FILTER (WHERE ${STRANGER_FACE_SQL})::text AS stranger
         ${source}
        GROUP BY 1`,
        params,
      );
    const statusCounts = { all: 0, matched: 0, stranger: 0 };
    const hourly = Array.from({ length: 24 }, (_, hour) => ({ hour, appear: 0 }));
    for (const row of rows) {
      const matched = Number(row.matched);
      const stranger = Number(row.stranger);
      statusCounts.matched += matched;
      statusCounts.stranger += stranger;
      statusCounts.all += matched + stranger;
      hourly[row.hour].appear =
        (status === 'stranger' ? 0 : matched) +
        (status === 'matched' ? 0 : stranger);
    }
    const total = statusCounts[status ?? 'all'];

    const recent: Array<{ event_time: Date; user_id: string | null }> = total
      ? await this.dataSource.query(
          `SELECT e.event_time, NULLIF(e.payload_json->>'userId', '') AS user_id
         ${source}${status ? ` AND ${status === 'matched' ? KNOWN_FACE_SQL : STRANGER_FACE_SQL}` : ''}
        ORDER BY e.event_time DESC
        LIMIT ${RECENT_LIMIT}`,
          params,
        )
      : [];

    return {
      events: [...recent].reverse().map((r) => ({
        eventTime: new Date(r.event_time).toISOString(),
        eventType: 'appear',
        userId: r.user_id,
        isStranger: r.user_id === null,
      })),
      statusCounts,
      summary: { total, hourly },
    };
  }
}
