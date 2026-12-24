import { filterValues } from '../../../common/utils/filter-selection.js';
import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { ShortCache } from '../../../common/utils/short-cache.util.js';
import type { CameraOption } from '../../../common/utils/camera-option.js';
import { normalizePlate } from '../utils/normalize-plate.js';
import type { ListVehicleHistoryQueryDto } from '../dto/list-vehicle-history-query.dto.js';
import {
  CONTROL_LIST_FLAG_COLUMNS,
  CONTROL_LIST_FLAG_JOIN,
} from '../utils/control-list-flag.sql.js';
import {
  CHANNEL_CAMERA_SQL,
  CHANNEL_ZONE_SQL,
  NOT_PEDESTRIAN_SQL,
  VEHICLE_EVENT_TYPES,
  vehicleArms,
  vehiclePageSql,
} from '../utils/vehicle-event.sql.js';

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
/** Số lượt của một tổ hợp kết quả nhận diện / loại xe / cổng / camera. */
interface CountRow {
  match_state: string | null;
  vehicle_type: string | null;
  zone_id: string | null;
  camera_name: string | null;
  n: number;
}

type FacetField = 'matchState' | 'vehicleType' | 'cameraName' | 'zoneId';

/** Số lượt cạnh từng lựa chọn của ô lọc (theo các ô lọc KHÁC); khoá '' = tất cả. */
export type VehicleHistoryFacets = Record<FacetField, Record<string, number>>;

const FACET_COLUMNS: Record<FacetField, keyof Omit<CountRow, 'n'>> = {
  matchState: 'match_state',
  vehicleType: 'vehicle_type',
  cameraName: 'camera_name',
  zoneId: 'zone_id',
};

export interface PaginationMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
  /** CHỈ admin (listAll). */
  facets?: VehicleHistoryFacets;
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

const CHANNEL_SQL = `iot_device_events.payload_json->>'channelId'`;

/** Cùng một phạm vi cổng cho danh sách, số đếm và lựa chọn camera. Không suy đoán qua tên. */
const GATE_CAMERA_SQL = `(
  iot_device_events.zone_id = ANY(ARRAY(
    SELECT gate_zone.id FROM zones gate_zone
     WHERE gate_zone.zone_type = 'gate' AND gate_zone.deleted_at IS NULL))
  OR iot_device_events.device_id = ANY(ARRAY(
    SELECT gate_device.id FROM iot_devices gate_device
      JOIN zones gate_zone ON gate_zone.id = gate_device.zone_id
     WHERE gate_zone.zone_type = 'gate' AND gate_zone.deleted_at IS NULL))
  OR ${CHANNEL_SQL} = ANY(ARRAY(
    SELECT gate_map.channel FROM (${CHANNEL_ZONE_SQL}) gate_map
     WHERE gate_map.zone_type = 'gate'))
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
 * Tốc độ (2026-12-24): mỗi lần gọi 2 câu — (1) câu trang chỉ dò tên cho đúng một trang, (2) câu
 * đếm gom theo tổ hợp camera/cổng/loại xe/kết quả rồi tính tổng và số cạnh ô lọc ở đây, nhớ 10 giây.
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
 * của userId, xem VehicleHistoryItem.owner). Khi lọc theo tên chủ xe, JOIN users PHẢI có ở
 * CẢ COUNT lẫn bước cắt trang, vì `where` tham chiếu u.full_name.
 *
 * `iot_device_events.` prefix BẮT BUỘC trên MỌI cột (KHÔNG chỉ để rõ ràng) — sau khi
 * JOIN, users CÓ cột `id` trùng tên; để trần sẽ ném lỗi
 * Postgres "column reference is ambiguous". `where` dùng chung cho COUNT lẫn rows nên
 * PHẢI qualify nhất quán ở mọi nơi build `where` (kể cả event_type/event_time, dù 2 cột
 * đó hiện chưa trùng tên với bảng nào khác — giữ prefix để an toàn nếu JOIN thêm sau này).
 */
@Injectable()
export class VehicleHistoryService {
  private readonly counts = new ShortCache<CountRow[]>(10_000);
  private readonly cameras = new ShortCache<CameraOption[]>(60_000);

  constructor(private readonly dataSource: DataSource) {}

  /** USER: chỉ event matched của current user. Output KHÔNG userId. */
  async listForUser(
    userId: string,
    query: ListVehicleHistoryQueryDto,
  ): Promise<{ items: VehicleHistoryItem[]; meta: PaginationMeta }> {
    const params: unknown[] = [...VEHICLE_EVENT_TYPES, userId];
    let where = `${NOT_PEDESTRIAN_SQL} AND iot_device_events.payload_json->>'userId' = $${params.length}`;
    where = this.applyFilters(query, params, where);
    return this.paginate(where, params, query, false);
  }

  /** ADMIN: tất cả event vehicle (matched + unmatched). Output CÓ userId. */
  async listAll(
    query: ListVehicleHistoryQueryDto,
  ): Promise<{ items: VehicleHistoryItem[]; meta: PaginationMeta }> {
    const params: unknown[] = [...VEHICLE_EVENT_TYPES];
    let where = `${NOT_PEDESTRIAN_SQL} AND ${GATE_CAMERA_SQL}`;
    // ownerName (yêu cầu FE 2026-08-08): lọc theo users.full_name — CHỈ khả dụng ở listAll
    // (listForUser KHÔNG gọi nhánh này, DTO field bị bỏ qua).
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
  listCameras(): Promise<CameraOption[]> {
    return this.cameras.get('', () => this.loadCameras());
  }

  /** Khu vực của camera: theo cấu hình kênh, rồi tới thiết bị, cuối cùng mới theo lượt xe cũ. */
  private async loadCameras(): Promise<CameraOption[]> {
    const rows: Array<{ camera_name: string; zone_ids: string[] }> =
      await this.dataSource.manager.query(
        `WITH configured_cameras AS (
           ${CHANNEL_CAMERA_SQL}
         ), inventory_cameras AS (
           SELECT COALESCE(mapped.camera_name, NULLIF(device.device_name, '')) AS camera_name,
                  gate_zone.id AS zone_id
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
         ), gate_cameras AS (
           -- Kênh đã gán cổng: luôn hiện, không yêu cầu có sự kiện xe.
           SELECT camera.camera_name, gate_zone.id AS zone_id, 1 AS source FROM configured_cameras camera
             JOIN system_configs gate_map ON gate_map.config_key = 'ivss.channel_zone_map' AND gate_map.is_active = true
             JOIN zones gate_zone ON gate_zone.id::text = gate_map.config_json->>camera.mapped_channel
              AND gate_zone.zone_type = 'gate' AND gate_zone.deleted_at IS NULL
           UNION
           -- Camera gán trực tiếp khu vực cổng, kể cả chưa có ánh xạ kênh.
           SELECT camera_name, zone_id, 2 FROM inventory_cameras
           UNION
           -- Giữ khả năng lọc camera trong dữ liệu cũ tại cổng.
           SELECT COALESCE(camera.camera_name, NULLIF(anpr_device.device_name, '')) AS camera_name,
                  COALESCE(history.zone_id, anpr_device.zone_id), 3
             FROM (SELECT DISTINCT seen.channel, seen.device_id, seen.zone_id FROM (
          ${vehicleArms(
            `DISTINCT ${CHANNEL_SQL} AS channel, iot_device_events.device_id, iot_device_events.zone_id`,
            '',
            `${NOT_PEDESTRIAN_SQL} AND ${GATE_CAMERA_SQL}`,
          )}
             ) seen) history
             LEFT JOIN configured_cameras camera ON camera.mapped_channel = history.channel
             LEFT JOIN iot_devices anpr_device ON anpr_device.id = history.device_id
         )
         SELECT ranked.camera_name,
                COALESCE(array_agg(DISTINCT ranked.zone_id::text)
                  FILTER (WHERE ranked.zone_id IS NOT NULL AND ranked.source = ranked.best), '{}') AS zone_ids
           FROM (SELECT gate_cameras.*,
                        MIN(source) FILTER (WHERE zone_id IS NOT NULL) OVER (PARTITION BY camera_name) AS best
                   FROM gate_cameras WHERE camera_name IS NOT NULL) ranked
          GROUP BY ranked.camera_name
          ORDER BY ranked.camera_name`,
        [...VEHICLE_EVENT_TYPES],
      );
    return rows.map((r) => ({ name: r.camera_name, zoneIds: r.zone_ids }));
  }

  /** Điều kiện chung của câu trang và câu đếm: from/to/direction/plateNumber(normalized). Bind index tiếp nối. */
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
    return where;
  }

  /** Các ô lọc có số đếm bên cạnh. listForUser không lọc theo kết quả nhận diện. */
  private facetFilters(
    query: ListVehicleHistoryQueryDto,
    isAdmin: boolean,
  ): Partial<Record<FacetField, string[]>> {
    const picked: Partial<Record<FacetField, string[]>> = {};
    if (isAdmin && query.matchState)
      picked.matchState = filterValues(query.matchState);
    if (query.vehicleType)
      picked.vehicleType = filterValues(query.vehicleType).map((value) =>
        value.toLowerCase(),
      );
    if (query.cameraName) picked.cameraName = filterValues(query.cameraName);
    if (query.zoneId) picked.zoneId = filterValues(query.zoneId);
    return picked;
  }

  /** Cùng nghĩa với cách tính cột ở loadCounts, viết để lọc nhanh từng lượt xe. */
  private applyFacetFilters(
    picked: Partial<Record<FacetField, string[]>>,
    params: unknown[],
    where: string,
  ): string {
    if (picked.matchState) {
      params.push(picked.matchState);
      where += ` AND iot_device_events.payload_json->>'matchState' = ANY($${params.length}::text[])`;
    }
    if (picked.vehicleType) {
      params.push(picked.vehicleType);
      where += ` AND LOWER(COALESCE(NULLIF(iot_device_events.payload_json->>'vehicleType', ''), vr.vehicle_type)) = ANY($${params.length}::text[])`;
    }
    if (picked.cameraName) {
      params.push(picked.cameraName);
      where += ` AND (${CHANNEL_SQL} = ANY(ARRAY(
          SELECT named.mapped_channel FROM (${CHANNEL_CAMERA_SQL}) named
           WHERE named.camera_name = ANY($${params.length}::text[])))
        OR (iot_device_events.device_id = ANY(ARRAY(
              SELECT named_device.id FROM iot_devices named_device
               WHERE named_device.device_name = ANY($${params.length}::text[])))
            AND COALESCE(${CHANNEL_SQL} = ANY(ARRAY(
              SELECT named.mapped_channel FROM (${CHANNEL_CAMERA_SQL}) named)), false) = false))`;
    }
    if (picked.zoneId) {
      params.push(picked.zoneId);
      where += ` AND (iot_device_events.zone_id::text = ANY($${params.length}::text[])
        OR (iot_device_events.zone_id IS NULL AND ${CHANNEL_SQL} = ANY(ARRAY(
              SELECT channel_map.channel FROM (${CHANNEL_ZONE_SQL}) channel_map
               WHERE channel_map.zone_id::text = ANY($${params.length}::text[])))))`;
    }
    return where;
  }

  /** Số lượt theo từng tổ hợp, cho mọi lựa chọn của các ô lọc cùng lúc. */
  private loadCounts(
    joins: string,
    where: string,
    params: unknown[],
  ): Promise<CountRow[]> {
    const arms = vehicleArms(
      `${CHANNEL_SQL} AS channel,
              iot_device_events.device_id,
              iot_device_events.zone_id,
              LOWER(COALESCE(NULLIF(iot_device_events.payload_json->>'vehicleType', ''), vr.vehicle_type)) AS vehicle_type,
              iot_device_events.payload_json->>'matchState' AS match_state`,
      joins,
      where,
    );
    return this.counts.get(JSON.stringify([where, params]), () =>
      this.dataSource.manager.query(
        `SELECT grouped.match_state,
              grouped.vehicle_type,
              COALESCE(grouped.zone_id, channel_map.zone_id)::text AS zone_id,
              COALESCE(named.camera_name, NULLIF(anpr_device.device_name, '')) AS camera_name,
              SUM(grouped.n)::int AS n
         FROM (
           SELECT seen.channel, seen.device_id, seen.zone_id, seen.vehicle_type, seen.match_state, COUNT(*) AS n
             FROM (
          ${arms}
             ) seen
            GROUP BY 1, 2, 3, 4, 5
         ) grouped
         LEFT JOIN (${CHANNEL_CAMERA_SQL}) named ON named.mapped_channel = grouped.channel
         LEFT JOIN (${CHANNEL_ZONE_SQL}) channel_map ON channel_map.channel = grouped.channel
         LEFT JOIN iot_devices anpr_device ON anpr_device.id = grouped.device_id
        GROUP BY 1, 2, 3, 4`,
        params,
      ),
    );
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
    // Biển đang dùng là duy nhất (UQ_vehicle_plate_number_active) → không nhân dòng.
    const vehicleRegistrationJoin = `
      LEFT JOIN vehicle_registrations vr
             ON vr.plate_number = iot_device_events.payload_json->>'plateNumber'
            AND vr.deleted_at IS NULL`;
    const ownerFilterJoin = where.includes('u.full_name') ? ownerJoin : '';

    const picked = this.facetFilters(query, includeUserId);
    const pageParams = [...params];
    const pageWhere = this.applyFacetFilters(picked, pageParams, where);
    const pageSql = vehiclePageSql(
      `${picked.vehicleType ? vehicleRegistrationJoin : ''} ${ownerFilterJoin}`,
      pageWhere,
      pageParams.length + 1,
      pageParams.length + 2,
    );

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
    const [countRows, rows]: [CountRow[], HistoryRow[]] = await Promise.all([
      this.loadCounts(
        `${vehicleRegistrationJoin} ${ownerFilterJoin}`,
        where,
        params,
      ),
      this.dataSource.manager.query(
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
         FROM (
          ${pageSql}
         ) page_ids
         JOIN iot_device_events ON iot_device_events.id = page_ids.id
         ${CONTROL_LIST_FLAG_JOIN}
         ${vehicleRegistrationJoin}
         ${ownerJoin}
         ${departmentJoin}
         LEFT JOIN iot_devices anpr_device ON anpr_device.id = iot_device_events.device_id
         LEFT JOIN zones event_zone ON event_zone.id = iot_device_events.zone_id
                                   AND event_zone.deleted_at IS NULL
        ORDER BY iot_device_events.event_time DESC, iot_device_events.id DESC`,
        [...pageParams, limit, offset],
      ),
    ]);

    /** Số lượt thoả mọi ô lọc đang chọn, trừ ô `skip`. */
    const matching = (skip?: FacetField) =>
      countRows.filter((c) =>
        (Object.keys(picked) as FacetField[]).every(
          (field) =>
            field === skip ||
            picked[field]!.includes(c[FACET_COLUMNS[field]] as string),
        ),
      );
    const total = matching().reduce((sum, c) => sum + c.n, 0);
    const countBy = (field: FacetField) => {
      const out: Record<string, number> = { '': 0 };
      for (const c of matching(field)) {
        out[''] += c.n;
        const value = c[FACET_COLUMNS[field]];
        if (value) out[value] = (out[value] ?? 0) + c.n;
      }
      return out;
    };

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
      meta: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
        ...(includeUserId && {
          facets: {
            matchState: countBy('matchState'),
            vehicleType: countBy('vehicleType'),
            cameraName: countBy('cameraName'),
            zoneId: countBy('zoneId'),
          },
        }),
      },
    };
  }
}
