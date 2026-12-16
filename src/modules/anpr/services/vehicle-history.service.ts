import { filterValues } from '../../../common/utils/filter-selection.js';
import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { normalizePlate } from '../utils/normalize-plate.js';
import type { ListVehicleHistoryQueryDto } from '../dto/list-vehicle-history-query.dto.js';
import {
  CONTROL_LIST_FLAG_COLUMNS,
  CONTROL_LIST_FLAG_JOIN,
} from '../utils/control-list-flag.sql.js';

interface HistoryRow {
  id: string;
  plate_color?: string | null;
  confidence?: number | null;
  first_seen_at?: string | null;
  last_seen_at?: string | null;
  plate_number: string | null;
  channel_id: number | null;
  direction: string | null;
  vehicle_type: string | null;
  match_state: string | null;
  event_time: Date;
  utc: string | null;
  is_blacklisted: boolean;
  list_type: string | null;
  user_id?: string | null;
  owner_id?: string | null;
  owner_full_name?: string | null;
  owner_type?: string | null;
  owner_avatar_url?: string | null;
  owner_email?: string | null;
  owner_department?: string | null;
  zone_name: string | null;
  camera_name: string | null;
}
interface CountRow {
  total: number;
}

export interface PaginationMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface VehicleHistoryItem {
  /** iot_device_events.id — FE dùng để gọi GET ivss/device-events/:id/snapshot (404 nếu không có ảnh). */
  id: string;
  plateNumber: string | null;
  channelId: number | null;
  direction: string | null;
  /**
   * Loại phương tiện: ưu tiên event payload do camera/bridge gửi, fallback sang
   * vehicle_registrations.vehicle_type theo biển số nếu camera chưa phân loại.
   */
  vehicleType: string | null;
  matchState: string | null;
  eventTime: Date;
  utc: string | null;
  /**
   * STT 19: true nếu biển nằm trong vehicle_control_list (active) TẠI thời điểm xe qua —
   * xem utils/control-list-flag.sql.ts (thay JOIN security_alerts cũ, vốn sai cho lượt sau).
   */
  isBlacklisted: boolean;
  /** vehicle_control_list.list_type ('blocklist' ưu tiên | 'watchlist'); null nếu isBlacklisted=false. */
  listType: string | null;
  zoneName: string | null;
  cameraName: string | null;
  /** HGVision: loại biển (lp_type, VD "Biển xanh") / màu biển camera IVSS. */
  plateColor: string | null;
  /** HGVision: độ tin cậy 0..1; null với sự kiện cũ / nguồn khác. */
  confidence: number | null;
  firstSeenAt: string | null;
  lastSeenAt: string | null;
  userId?: string | null; // CHỈ admin (listAll)
  /**
   * Thông tin đầy đủ chủ xe (yêu cầu FE 2026-08-08) — CHỈ admin (listAll), LEFT JOIN
   * users/departments qua payload_json->>'userId'. null nếu unmatched (chưa xác định
   * chủ xe) hoặc user đã bị xóa khỏi bảng users. KHÔNG có ở listForUser (privacy-by-
   * design — xem comment userId, và DTO ownerName).
   */
  owner?: VehicleOwnerInfo | null;
  ownerName?: string | null;
}

export interface VehicleOwnerInfo {
  id: string;
  fullName: string;
  avatarUrl: string | null;
  email: string;
  /** departments.department_name qua users.department_id; null nếu chưa gán phòng ban. */
  department: string | null;
}

const VEHICLE_EVENT_TYPES = ['ivss_vehicle_event', 'camera_vehicle_event'];
const VEHICLE_EVENT_TYPE_SQL = VEHICLE_EVENT_TYPES.map(
  (_, idx) => `$${idx + 1}`,
).join(', ');

/**
 * Camera nhận diện cả người đi bộ (vehicleType = 'pedestrian') — không có biển số nên loại khỏi
 * mọi màn kiểm soát xe (danh sách, số đếm, phân trang). Chuỗi cố định, không có input người dùng.
 */
const NOT_PEDESTRIAN_SQL = `LOWER(COALESCE(iot_device_events.payload_json->>'vehicleType', '')) <> 'pedestrian'`;

/** Cùng một phạm vi cổng cho danh sách, số đếm và lựa chọn camera. Không suy đoán qua tên. */
const GATE_CAMERA_SQL = `EXISTS (
  SELECT 1 FROM zones gate_zone
   WHERE gate_zone.zone_type = 'gate' AND gate_zone.deleted_at IS NULL
     AND (gate_zone.id = iot_device_events.zone_id
       OR gate_zone.id = anpr_device.zone_id
       OR EXISTS (
         SELECT 1 FROM system_configs gate_map
          WHERE gate_map.config_key = 'ivss.channel_zone_map'
            AND gate_map.is_active = true
            AND gate_map.config_json->>(iot_device_events.payload_json->>'channelId') = gate_zone.id::text
       ))
)`;

/** Giữ nguyên tên nguồn dùng để lọc, kể cả tên không dấu và mã Gate2A-3. */
const CAMERA_NAME_SQL = `COALESCE((SELECT camera.camera_name
    FROM system_configs sc
    CROSS JOIN LATERAL jsonb_each_text(COALESCE(sc.config_json, '{}'::jsonb)) camera(camera_name, mapped_channel)
   WHERE sc.config_key = 'hgvision.camera_channel_map'
     AND sc.is_active = true
     AND camera.mapped_channel = iot_device_events.payload_json->>'channelId'
   ORDER BY camera.camera_name
   LIMIT 1), NULLIF(anpr_device.device_name, ''))`;

/**
 * VehicleHistoryService (VHI-001 / UC7) — lịch sử ra/vào cổng (read-only).
 *
 * 2 method: listForUser (xe CỦA MÌNH, payload_json->>'userId'=current) / listAll (admin, tất cả).
 * Raw SQL mirror UC6 (bind index động + COUNT). DATA-01 C1-isolation: CHỈ event_type='ivss_vehicle_event'.
 * Ràng buộc: plateNumber filter qua normalizePlate (UC1) TRƯỚC khi so (DB lưu đã normalize).
 * SEC-03 bind tham số. KHÔNG dùng VehicleRegistrationService.
 *
 * isBlacklisted/listType (STT 19, 2026-10-08): LATERAL vehicle_control_list theo biển +
 * thời điểm (utils/control-list-flag.sql.ts) — thay LEFT JOIN security_alerts cũ (chỉ đúng
 * cho lượt ĐẦU của mỗi alert mở, do bumpOccurrence gộp lượt sau). KHÔNG đụng luồng ghi.
 * LATERAL chỉ có ở rows query (KHÔNG cần ở COUNT — isBlacklisted không phải filter).
 *
 * owner/ownerName (yêu cầu FE 2026-08-08): LEFT JOIN users/departments qua
 * payload_json->>'userId', CHỈ khi includeUserId=true (listAll — mirror lý do privacy
 * của userId, xem VehicleHistoryItem.owner). KHÁC control-list — JOIN users PHẢI có ở
 * CẢ COUNT lẫn rows, vì `where` có thể tham chiếu u.full_name (filter ownerName).
 *
 * `iot_device_events.` prefix BẮT BUỘC trên MỌI cột (KHÔNG chỉ để rõ ràng) — sau khi
 * JOIN, users CÓ cột `id` trùng tên; để trần sẽ ném lỗi
 * Postgres "column reference is ambiguous". `where` dùng chung cho COUNT lẫn rows nên
 * PHẢI qualify nhất quán ở mọi nơi build `where` (kể cả event_type/event_time, dù 2 cột
 * đó hiện chưa trùng tên với bảng nào khác — giữ prefix để an toàn nếu JOIN thêm sau này).
 */
@Injectable()
export class VehicleHistoryService {
  constructor(private readonly dataSource: DataSource) {}

  /** USER: chỉ event matched của current user. Output KHÔNG userId. */
  async listForUser(
    userId: string,
    query: ListVehicleHistoryQueryDto,
  ): Promise<{ items: VehicleHistoryItem[]; meta: PaginationMeta }> {
    const params: unknown[] = [...VEHICLE_EVENT_TYPES, userId];
    let where = `iot_device_events.event_type IN (${VEHICLE_EVENT_TYPE_SQL}) AND ${NOT_PEDESTRIAN_SQL} AND iot_device_events.payload_json->>'userId' = $${params.length}`;
    where = this.applyFilters(query, params, where);
    return this.paginate(where, params, query, false);
  }

  /** ADMIN: tất cả event vehicle (matched + unmatched). Output CÓ userId. */
  async listAll(
    query: ListVehicleHistoryQueryDto,
  ): Promise<{ items: VehicleHistoryItem[]; meta: PaginationMeta }> {
    const params: unknown[] = [...VEHICLE_EVENT_TYPES];
    let where = `iot_device_events.event_type IN (${VEHICLE_EVENT_TYPE_SQL}) AND ${NOT_PEDESTRIAN_SQL} AND ${GATE_CAMERA_SQL}`;
    if (query.matchState) {
      params.push(filterValues(query.matchState));
      where += ` AND iot_device_events.payload_json->>'matchState' = ANY($${params.length}::text[])`;
    }
    // ownerName (yêu cầu FE 2026-08-08): lọc theo users.full_name — CHỈ khả dụng ở
    // listAll vì `where` này CHỈ dùng cho query có JOIN users (paginate() JOIN users
    // khi includeUserId=true). listForUser KHÔNG gọi nhánh này (DTO field bị bỏ qua).
    if (query.ownerName) {
      params.push(`%${query.ownerName}%`);
      where += ` AND u.full_name ILIKE $${params.length}`;
    }
    // q (2026-12-09): ô tìm kiếm chung — một phần biển số HOẶC tên chủ xe. Trước đây FE
    // gửi cùng chữ vào plateNumber + ownerName → AND nhau → gõ tên chủ xe luôn ra rỗng.
    const q = query.q?.trim();
    if (q) {
      const plate = q.toUpperCase().replace(/[^A-Z0-9]/g, '');
      params.push(`%${q.replace(/[%_\\]/g, (c) => '\\' + c)}%`);
      const nameIdx = params.length;
      if (plate) {
        params.push(`%${plate}%`);
        where += ` AND (regexp_replace(upper(iot_device_events.payload_json->>'plateNumber'), '[^A-Z0-9]', '', 'g') LIKE $${params.length} OR u.full_name ILIKE $${nameIdx})`;
      } else {
        where += ` AND u.full_name ILIKE $${nameIdx}`;
      }
    }
    where = this.applyFilters(query, params, where);
    return this.paginate(where, params, query, true);
  }

  /** Tất cả camera đã gán cổng (kể cả 0 lượt), cộng camera trong lịch sử cổng. */
  async listCameraNames(): Promise<string[]> {
    const rows: Array<{ camera_name: string }> =
      await this.dataSource.manager.query(
        `WITH configured_cameras AS (
           SELECT DISTINCT ON (camera.mapped_channel) camera.camera_name, camera.mapped_channel
             FROM system_configs sc
             CROSS JOIN LATERAL jsonb_each_text(COALESCE(sc.config_json, '{}'::jsonb)) camera(camera_name, mapped_channel)
            WHERE sc.config_key = 'hgvision.camera_channel_map' AND sc.is_active = true
            ORDER BY camera.mapped_channel, camera.camera_name
         ), inventory_cameras AS (
           SELECT COALESCE(mapped.camera_name, NULLIF(device.device_name, '')) AS camera_name
             FROM iot_devices device
             JOIN zones gate_zone ON gate_zone.id = device.zone_id
              AND gate_zone.zone_type = 'gate' AND gate_zone.deleted_at IS NULL
             LEFT JOIN LATERAL (
               SELECT camera.camera_name FROM configured_cameras camera
                WHERE LOWER(camera.camera_name) = ANY(ARRAY[
                  LOWER(device.metadata_json->>'camera_name'),
                  LOWER(device.device_code), LOWER(device.device_name)
                ])
                ORDER BY camera.camera_name LIMIT 1
             ) mapped ON true
            WHERE device.device_type IN ('ip_camera', 'security_camera', 'door_camera', 'anpr_camera', 'face_camera', 'room_camera')
         )
         SELECT DISTINCT camera_name FROM (
           -- Kênh đã gán cổng: luôn hiện, không yêu cầu có sự kiện xe.
           SELECT camera.camera_name FROM configured_cameras camera
             JOIN system_configs gate_map ON gate_map.config_key = 'ivss.channel_zone_map' AND gate_map.is_active = true
             JOIN zones gate_zone ON gate_zone.id::text = gate_map.config_json->>camera.mapped_channel
              AND gate_zone.zone_type = 'gate' AND gate_zone.deleted_at IS NULL
           UNION
           -- Camera gán trực tiếp khu vực cổng, kể cả chưa có ánh xạ kênh.
           SELECT camera_name FROM inventory_cameras
           UNION
           -- Giữ khả năng lọc camera trong dữ liệu cũ tại cổng.
           SELECT ${CAMERA_NAME_SQL} AS camera_name
             FROM iot_device_events
             LEFT JOIN iot_devices anpr_device ON anpr_device.id = iot_device_events.device_id
            WHERE iot_device_events.event_type IN (${VEHICLE_EVENT_TYPE_SQL})
              AND ${NOT_PEDESTRIAN_SQL}
              AND ${GATE_CAMERA_SQL}
         ) gate_cameras
         WHERE camera_name IS NOT NULL
         ORDER BY camera_name`,
        [...VEHICLE_EVENT_TYPES],
      );
    return rows.map((r) => r.camera_name);
  }

  /** Filter động (mutate params): from/to/direction/plateNumber(normalized). Bind index tiếp nối. */
  private applyFilters(
    query: ListVehicleHistoryQueryDto,
    params: unknown[],
    where: string,
  ): string {
    if (query.from) {
      params.push(query.from);
      where += ` AND iot_device_events.event_time >= $${params.length}`;
    }
    if (query.to) {
      params.push(query.to);
      where += ` AND iot_device_events.event_time <= $${params.length}`;
    }
    if (query.direction) {
      params.push(query.direction);
      where += ` AND iot_device_events.payload_json->>'direction' = $${params.length}`;
    }
    if (query.plateNumber) {
      // Ràng buộc: normalize TRƯỚC khi so (DB lưu đã normalize từ UC4/UC5).
      params.push(normalizePlate(query.plateNumber));
      where += ` AND iot_device_events.payload_json->>'plateNumber' = $${params.length}`;
    }
    if (query.vehicleType) {
      params.push(
        filterValues(query.vehicleType).map((value) => value.toLowerCase()),
      );
      where += ` AND LOWER(COALESCE(NULLIF(iot_device_events.payload_json->>'vehicleType', ''), vr.vehicle_type)) = ANY($${params.length}::text[])`;
    }
    if (query.cameraName) {
      params.push(filterValues(query.cameraName));
      where += ` AND ${CAMERA_NAME_SQL} = ANY($${params.length}::text[])`;
    }
    if (query.zoneId) {
      params.push(filterValues(query.zoneId));
      where += ` AND COALESCE(iot_device_events.zone_id::text, (SELECT z.id::text
          FROM system_configs sc
          JOIN zones z ON z.id::text = sc.config_json->>(iot_device_events.payload_json->>'channelId')
         WHERE sc.config_key = 'ivss.channel_zone_map'
           AND sc.is_active = true
           AND z.deleted_at IS NULL
         LIMIT 1)) = ANY($${params.length}::text[])`;
    }
    return where;
  }

  private async paginate(
    where: string,
    params: unknown[],
    query: ListVehicleHistoryQueryDto,
    includeUserId: boolean,
  ): Promise<{ items: VehicleHistoryItem[]; meta: PaginationMeta }> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const offset = (page - 1) * limit;

    // owner (yêu cầu FE 2026-08-08): LEFT JOIN qua PRIMARY KEY (users.id) → KHÔNG BAO
    // GIỜ nhân dòng, COUNT(*)/rows không đổi số lượng dù có JOIN hay không. CHỈ JOIN khi
    // includeUserId=true (mirror userId — cùng lý do privacy, xem VehicleHistoryItem.owner).
    // Cast (...)::uuid AN TOÀN vì payload_json->>'userId' LUÔN là null hoặc uuid hợp lệ
    // (nguồn: vehicle_registrations.user_id, cột uuid — xem vehicle-resolve.service.ts
    // resolveUserByPlate/onVehicleEvent — KHÔNG phải input người dùng tự do, không cần
    // guard định dạng ở tầng boundary).
    const ownerJoin = includeUserId
      ? `LEFT JOIN users u ON u.id = (iot_device_events.payload_json->>'userId')::uuid`
      : '';
    const departmentJoin = includeUserId
      ? `LEFT JOIN departments d ON d.id = u.department_id`
      : '';
    const vehicleRegistrationJoin = `
      LEFT JOIN vehicle_registrations vr
             ON vr.plate_number = iot_device_events.payload_json->>'plateNumber'
            AND vr.deleted_at IS NULL`;

    // total: COUNT cùng WHERE (KHÔNG limit/offset). Cần CÙNG JOIN users như rows query
    // vì `where` có thể tham chiếu u.full_name (filter ownerName, chỉ listAll truyền).
    const countRows: CountRow[] = await this.dataSource.manager.query(
      `SELECT COUNT(*)::int AS total
         FROM iot_device_events
         ${vehicleRegistrationJoin}
         LEFT JOIN iot_devices anpr_device ON anpr_device.id = iot_device_events.device_id
         ${ownerJoin}
         ${departmentJoin}
        WHERE ${where}`,
      params,
    );
    const total = countRows[0]?.total ?? 0;

    // rows: limit/offset SAU filter params → bind index liên tục.
    // STT 19: cờ danh sách đen qua CONTROL_LIST_FLAG_JOIN (LATERAL vehicle_control_list).
    // `iot_device_events.` prefix BẮT BUỘC trên id/payload_json — users CŨNG có cột id,
    // để trần sẽ ném lỗi "column reference is ambiguous" khi đã JOIN (u.id BẮT BUỘC).
    const userIdCol = includeUserId
      ? `, iot_device_events.payload_json->>'userId' AS user_id`
      : '';
    const ownerCols = includeUserId
      ? `, u.id                 AS owner_id,
              u.full_name       AS owner_full_name,
              vr.owner_type     AS owner_type,
              u.avatar_url      AS owner_avatar_url,
              u.email           AS owner_email,
              d.department_name AS owner_department`
      : '';
    const rows: HistoryRow[] = await this.dataSource.manager.query(
      `SELECT iot_device_events.id,
              iot_device_events.payload_json->>'plateNumber'        AS plate_number,
              (iot_device_events.payload_json->>'channelId')::int   AS channel_id,
              -- [FIX 2026-08-11, B4] Ưu tiên gateDirection (channel_direction_map, giá trị
              -- ĐÚNG dùng ghi gate_access_logs) — fallback direction (raw, eventAction) cho
              -- dữ liệu CŨ ghi trước fix này (chưa có key gateDirection → ->>'gateDirection'
              -- trả NULL → COALESCE rơi xuống direction, KHÔNG lỗi/KHÔNG trống).
              COALESCE(
                iot_device_events.payload_json->>'gateDirection',
                iot_device_events.payload_json->>'direction'
              )                                                     AS direction,
              COALESCE(
                NULLIF(iot_device_events.payload_json->>'vehicleType', ''),
                vr.vehicle_type
              )                                                     AS vehicle_type,
              iot_device_events.payload_json->>'matchState'         AS match_state,
              iot_device_events.event_time,
              iot_device_events.payload_json->>'utc'                AS utc,
              iot_device_events.payload_json->>'plateColor'         AS plate_color,
              (iot_device_events.payload_json->>'confidence')::float AS confidence,
              iot_device_events.payload_json->>'firstSeenAt'        AS first_seen_at,
              iot_device_events.payload_json->>'lastSeenAt'         AS last_seen_at,
              ${CONTROL_LIST_FLAG_COLUMNS}${userIdCol}${ownerCols}
              ,COALESCE(event_zone.zone_name, (SELECT z.zone_name
                  FROM system_configs sc
                  JOIN zones z ON z.id::text = sc.config_json->>(iot_device_events.payload_json->>'channelId')
                 WHERE sc.config_key = 'ivss.channel_zone_map'
                   AND sc.is_active = true
                   AND z.deleted_at IS NULL
                 LIMIT 1)) AS zone_name
              ,${CAMERA_NAME_SQL} AS camera_name
         FROM iot_device_events
         ${CONTROL_LIST_FLAG_JOIN}
         ${vehicleRegistrationJoin}
         ${ownerJoin}
         ${departmentJoin}
         LEFT JOIN iot_devices anpr_device ON anpr_device.id = iot_device_events.device_id
         LEFT JOIN zones event_zone ON event_zone.id = iot_device_events.zone_id
                                   AND event_zone.deleted_at IS NULL
        WHERE ${where}
        ORDER BY iot_device_events.event_time DESC
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset],
    );

    return {
      items: rows.map((r) => {
        const item: VehicleHistoryItem = {
          id: r.id,
          plateNumber: r.plate_number,
          channelId: r.channel_id,
          direction: r.direction,
          vehicleType: r.vehicle_type,
          matchState: r.match_state,
          eventTime: r.event_time,
          utc: r.utc,
          isBlacklisted: r.is_blacklisted,
          listType: r.list_type,
          zoneName: r.zone_name,
          cameraName: r.camera_name,
          plateColor: r.plate_color ?? null,
          confidence: r.confidence ?? null,
          firstSeenAt: r.first_seen_at ?? null,
          lastSeenAt: r.last_seen_at ?? null,
        };
        if (includeUserId) {
          item.userId = r.user_id ?? null;
          item.ownerName =
            r.owner_type === 'school' ? 'Trường Đại học Kinh tế – Luật' : null;
          item.owner = r.owner_id
            ? {
                id: r.owner_id,
                fullName: r.owner_full_name ?? '',
                avatarUrl: r.owner_avatar_url ?? null,
                email: r.owner_email ?? '',
                department: r.owner_department ?? null,
              }
            : null;
        }
        return item;
      }),
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  }
}
