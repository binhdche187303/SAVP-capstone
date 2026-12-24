import { CHANNEL_ZONE_SQL } from '../utils/channel-zone.sql.js';
import {
  FACE_EVENT_TYPE,
  KNOWN_FACE_SQL,
  STRANGER_FACE_SQL,
} from '../utils/face-event.sql.js';
import { realCameraJoin, realCameraSelect } from '../utils/real-camera.sql.js';
import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { CameraOption } from '../../../common/utils/camera-option.js';
import type {
  ZoneAccessLogEventDto,
  ZoneAccessLogResponseDto,
} from '../dto/zone-access-log-response.dto.js';

interface AccessLogRow {
  id: string;
  event_time: Date | string;
  user_id: string | null;
  full_name: string | null;
  avatar_url: string | null;
  email: string | null;
  department_name: string | null;
  employee_code: string | null;
  direction: string | null;
  match_state: string | null;
  similarity: string | null;
  device_id: string | null;
  device_code: string | null;
  device_name: string | null;
  group_names: string[] | null;
  zone_id: string | null;
  zone_name: string | null;
  building: string | null;
  floor: string | null;
  camera_name: string | null;
}

interface ZoneRow {
  zone_name: string;
}

interface CountRow {
  total: string;
  matched: string;
  unmatched: string;
}

export interface ZoneAccessLogQueryOptions {
  date?: string;
  /** Khoảng ngày (YYYY-MM-DD, giờ VN, gồm cả 2 đầu) — ưu tiên hơn `date` khi có. */
  from?: string;
  to?: string;
  page?: number;
  limit?: number;
  search?: string;
  /** 'matched' = người quen (khớp danh tính), 'stranger' = người lạ; bỏ trống = tất cả. */
  status?: 'matched' | 'stranger';
  /** "Tìm gần đây": mốc giờ chính xác (ISO 8601), lọc thêm trong khoảng ngày from/to. */
  fromTime?: string;
  toTime?: string;
  /** Tên camera HGVision (khoá của hgvision.camera_channel_map); rỗng/thiếu = mọi camera. */
  cameras?: string[];
  /** Lọc ĐÚNG 1 người (users.id) — chọn từ danh sách, tránh lẫn người trùng tên. */
  userId?: string;
}

/** Bảng kênh ↔ tên camera: system_configs['hgvision.camera_channel_map'] = {tên camera: kênh}. */
const CAMERA_MAP_SQL = `SELECT m.camera_name, m.channel
           FROM system_configs sc
           CROSS JOIN LATERAL jsonb_each_text(COALESCE(sc.config_json, '{}'::jsonb)) m(camera_name, channel)
          WHERE sc.config_key = 'hgvision.camera_channel_map' AND sc.is_active = true`;

/** Múi giờ nghiệp vụ — dùng cho CẢ mặc định `date` lẫn biên ngày trong SQL. */
const BUSINESS_TIMEZONE = 'Asia/Ho_Chi_Minh';
const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 20;

/**
 * IvssZoneAccessLogService (Zone Access Log — đường B, FIX 2026-08-11) — nhật ký ra/vào
 * theo NGÀY, cho MỘT zone khu vực. Mirror gần như 1:1 `IvssRoomAccessLogService` (RAL-001 /
 * Màn 2) — đổi `room_id`→`zone_id`, `room_name`→`zone_name`, JOIN `rooms`→JOIN `zones`.
 *
 * Khác bản room: (1) `zoneId = null` = TẤT CẢ khu vực (tổng quan trang Quản lý khu vực,
 * 2026-12-10) — chỉ event có zone_id thuộc zone chưa xóa mềm; (2) KHÔNG có filter `meetingId`
 * (zone khu vực không gắn cuộc họp — khác room).
 *
 * Đọc TRỰC TIẾP `iot_device_events.zone_id` (mới populate — xem
 * `ivss-presence-ingestion.service.ts`, INSERT `onFaceEvent()`) — CHỦ Ý KHÔNG đụng
 * `zone_presence_events`/`writeAppearEvent()`/`restricted-zone-intrusion` (đường A đã
 * recon riêng, có hệ quả nhiễu cảnh báo cần quyết định sản phẩm — ngoài phạm vi việc này).
 * `iot_device_events` vốn đã ghi CẢ người lạ (`payload_json->>'userId'` NULL) từ trước,
 * độc lập hoàn toàn với `zone_presence_events` — nên "hiển thị cả người quen lẫn người lạ"
 * đạt được ngay mà KHÔNG cần mở `user_id` NULL cho `zone_presence_events`.
 *
 * 100% READ-ONLY: không ghi DB, không gọi bridge, không emit WS.
 * SEC-03 bind tham số. SEC-01 KHÔNG lộ ảnh (payload chỉ metadata).
 */
@Injectable()
export class IvssZoneAccessLogService {
  constructor(private readonly dataSource: DataSource) {}

  /**
   * YYYY-MM-DD của HÔM NAY THEO GIỜ VIỆT NAM — dùng khi client không truyền `date`.
   * Mirror `IvssRoomAccessLogService.todayStr()` — Intl.DateTimeFormat('en-CA'), KHÔNG
   * getFullYear/getMonth/getDate (sai timezone trên EC2 chạy UTC).
   */
  private todayStr(): string {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: BUSINESS_TIMEZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  }

  /** "Người lạ" = KHÔNG nhận diện được danh tính (userId null) — mirror RAL-001/ALS-002. */
  private isStranger(userId: string | null): boolean {
    return userId === null;
  }

  /** Ngữ nghĩa `isUnmatched` — matchState bắt đầu bằng 'unmatched'. Mirror RAL-001/ALS-002. */
  private isUnmatched(matchState: string | null): boolean {
    return typeof matchState === 'string' && matchState.startsWith('unmatched');
  }

  async getZoneAccessLog(
    zoneId: string | null,
    options: ZoneAccessLogQueryOptions = {},
  ): Promise<ZoneAccessLogResponseDto> {
    const day = options.date ?? this.todayStr();
    const fromDay = options.from ?? options.to ?? day;
    const toDay = options.to ?? options.from ?? day;
    if (fromDay > toDay) {
      throw new BadRequestException({
        code: 'INVALID_DATE_RANGE',
        message: 'Ngày bắt đầu phải trước hoặc bằng ngày kết thúc.',
      });
    }
    const page = options.page ?? DEFAULT_PAGE;
    const limit = options.limit ?? DEFAULT_LIMIT;
    const search = options.search?.trim() ? options.search.trim() : null;
    const offset = (page - 1) * limit;

    // Zone phải tồn tại (loại soft-delete) — mirror cách RoomAccessLogService kiểm.
    // zoneId null (tất cả khu vực) thì bỏ qua — JOIN zones bên dưới đã loại zone xóa mềm.
    let zoneName: string | null = null;
    if (zoneId !== null) {
      const zones: ZoneRow[] = await this.dataSource.manager.query(
        `SELECT zone_name FROM zones WHERE id = $1 AND deleted_at IS NULL LIMIT 1`,
        [zoneId],
      );
      if (!zones[0]) {
        throw new NotFoundException({
          code: 'ZONE_NOT_FOUND',
          message: 'Zone not found.',
        });
      }
      zoneName = zones[0].zone_name ?? null;
    }

    // LEFT JOIN users: event chưa khớp danh tính có payload_json->>'userId' = NULL (hoặc
    // uid lạ) → full_name null, KHÔNG loại dòng khỏi kết quả (trừ khi có `search`).
    //
    // Biên ngày: [00:00, 24:00) GIỜ VIỆT NAM — mirror chính xác RAL-001 (đã nghiệm thu
    // bằng psql với SET TIME ZONE 'UTC', xem comment gốc ivss-room-access-log.service.ts).
    const whereSql = `
        WHERE e.event_type = $1
          AND e.event_time >= ($2::date::timestamp AT TIME ZONE '${BUSINESS_TIMEZONE}')
          AND e.event_time <  (($5::date + interval '1 day')::timestamp AT TIME ZONE '${BUSINESS_TIMEZONE}')
          AND ($3::uuid IS NULL OR e.zone_id = $3::uuid)
          AND ($4::text IS NULL OR u.full_name ILIKE '%' || $4::text || '%')
          AND ($6::timestamptz IS NULL OR e.event_time >= $6::timestamptz)
          AND ($7::timestamptz IS NULL OR e.event_time <= $7::timestamptz)
          AND ($9::uuid IS NULL OR u.id = $9::uuid)
          AND ($8::text[] IS NULL OR e.payload_json->>'channelId' IN (
                SELECT cm.channel FROM (${CAMERA_MAP_SQL}) cm
                 WHERE cm.camera_name = ANY($8::text[])))`;
    const fromSql = `
         FROM iot_device_events e
         JOIN zones z ON z.id = e.zone_id AND z.deleted_at IS NULL
         LEFT JOIN users u
                ON u.id = NULLIF(e.payload_json->>'userId', '')::uuid
         LEFT JOIN departments d ON d.id = u.department_id
         LEFT JOIN iot_devices dv ON dv.id = e.device_id`;
    const cameras = options.cameras?.length ? options.cameras : null;
    const filterParams = [
      FACE_EVENT_TYPE,
      fromDay,
      zoneId,
      search,
      toDay,
      options.fromTime ?? null,
      options.toTime ?? null,
      cameras,
      options.userId ?? null,
    ];

    // Đếm trên TOÀN BỘ kết quả lọc (không chỉ trang hiện tại) — matched/unmatched phải
    // phản ánh cả ngày, nếu đếm trong trang thì số liệu vô nghĩa khi phân trang.
    const countRows: CountRow[] = await this.dataSource.manager.query(
      `SELECT COUNT(*)::text AS total,
              COUNT(*) FILTER (WHERE ${KNOWN_FACE_SQL})::text AS matched,
              COUNT(*) FILTER (WHERE ${STRANGER_FACE_SQL})::text AS unmatched
         ${fromSql}
         ${whereSql}`,
      filterParams,
    );
    const allCount = parseInt(countRows[0]?.total ?? '0', 10);
    const matchedCount = parseInt(countRows[0]?.matched ?? '0', 10);
    const unmatchedCount = parseInt(countRows[0]?.unmatched ?? '0', 10);
    // Bộ đếm khớp/người lạ luôn tính trên cả ngày (để FE hiện số cho từng nút lọc);
    // chỉ danh sách + tổng phân trang bị lọc theo `status`.
    const statusSql =
      options.status === 'matched'
        ? ` AND ${KNOWN_FACE_SQL}`
        : options.status === 'stranger'
          ? ` AND ${STRANGER_FACE_SQL}`
          : '';
    const total =
      options.status === 'matched'
        ? matchedCount
        : options.status === 'stranger'
          ? unmatchedCount
          : allCount;

    const rows: AccessLogRow[] = await this.dataSource.manager.query(
      `SELECT e.id,
              e.event_time,
              e.payload_json->>'userId'     AS user_id,
              u.full_name                   AS full_name,
              u.avatar_url                  AS avatar_url,
              u.email                       AS email,
              d.department_name             AS department_name,
              u.employee_code               AS employee_code,
              e.payload_json->>'direction'  AS direction,
              e.payload_json->>'matchState' AS match_state,
              e.payload_json->>'similarity' AS similarity,
              ${realCameraSelect('rc', 'dv')},
              e.zone_id                     AS zone_id,
              z.zone_name                   AS zone_name,
              z.building                    AS building,
              z.floor                       AS floor,
              COALESCE((SELECT cm.camera_name FROM (${CAMERA_MAP_SQL}) cm
                         WHERE cm.channel = e.payload_json->>'channelId'
                         ORDER BY cm.camera_name LIMIT 1),
                       NULLIF(dv.device_name, '')) AS camera_name,
              (SELECT array_agg(cg.group_name ORDER BY cg.group_name)
                 FROM camera_group_members cgm JOIN camera_groups cg ON cg.id = cgm.group_id
                WHERE cgm.device_id = COALESCE(rc.id, e.device_id)) AS group_names
         ${fromSql}${realCameraJoin('rc', 'e.payload_json', 'dv')}
         ${whereSql}${statusSql}
        ORDER BY e.event_time DESC
        LIMIT $10 OFFSET $11`,
      [...filterParams, limit, offset],
    );

    const events: ZoneAccessLogEventDto[] = rows.map((r) => {
      const similarity = r.similarity === null ? null : Number(r.similarity);
      return {
        id: r.id,
        eventTime: new Date(r.event_time).toISOString(),
        userId: r.user_id ?? null,
        fullName: r.full_name ?? null,
        user: r.user_id
          ? {
              avatarUrl: r.avatar_url ?? null,
              email: r.email ?? null,
              department: r.department_name ?? null,
              employeeCode: r.employee_code ?? null,
            }
          : null,
        zoneId: r.zone_id ?? zoneId ?? '',
        zoneName: r.zone_name ?? zoneName,
        direction: r.direction ?? null,
        matchState: r.match_state ?? null,
        similarity: Number.isFinite(similarity) ? similarity : null,
        deviceId: r.device_id ?? null,
        deviceCode: r.device_code ?? null,
        deviceName: r.device_name ?? null,
        groupNames: r.group_names ?? [],
        building: r.building ?? null,
        floor: r.floor ?? null,
        cameraName: r.camera_name ?? null,
        isStranger: this.isStranger(r.user_id),
        isUnmatched: this.isUnmatched(r.match_state),
      };
    });

    return {
      zoneId,
      zoneName,
      date: fromDay,
      from: fromDay,
      to: toDay,
      totalEvents: total,
      matchedCount,
      unmatchedCount,
      pagination: {
        page,
        limit,
        total,
        totalPages: limit > 0 ? Math.ceil(total / limit) : 0,
      },
      events,
    };
  }

  /** Tên camera trong hgvision.camera_channel_map (mục "Tùy chỉnh" của Tìm gần đây). */
  async listCameras(): Promise<CameraOption[]> {
    const rows: Array<{ camera_name: string; zone_ids: string[] }> =
      await this.dataSource.manager.query(
        `SELECT cm.camera_name,
                COALESCE(array_agg(DISTINCT z.id::text) FILTER (WHERE z.id IS NOT NULL), '{}') AS zone_ids
           FROM (${CAMERA_MAP_SQL}) cm
           LEFT JOIN (
             SELECT cz.channel, cz.zone_id::text AS zone_id FROM (${CHANNEL_ZONE_SQL}) cz
              UNION
             SELECT zone_map.channel, zone_map.zone_id
               FROM system_configs sc
               CROSS JOIN LATERAL jsonb_each_text(COALESCE(sc.config_json, '{}'::jsonb)) zone_map(channel, zone_id)
              WHERE sc.config_key = 'ivss.channel_zone_map' AND sc.is_active = true
           ) channel_zone ON channel_zone.channel = cm.channel
           LEFT JOIN zones z ON z.id::text = channel_zone.zone_id AND z.deleted_at IS NULL
          GROUP BY cm.camera_name
          ORDER BY cm.camera_name`,
      );
    return rows.map((r) => ({ name: r.camera_name, zoneIds: r.zone_ids }));
  }
}
