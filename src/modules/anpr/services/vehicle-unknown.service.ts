import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { ShortCache } from '../../../common/utils/short-cache.util.js';
import type { ListUnknownVehiclesQueryDto } from '../dto/list-unknown-vehicles-query.dto.js';
import {
  CONTROL_LIST_FLAG_COLUMNS,
  CONTROL_LIST_FLAG_JOIN,
} from '../utils/control-list-flag.sql.js';
import {
  NOT_PEDESTRIAN_SQL,
  VEHICLE_EVENT_TYPES,
  vehicleArms,
  vehiclePageSql,
} from '../utils/vehicle-event.sql.js';

interface UnknownRow {
  id: string;
  plate_number: string | null;
  channel_id: number | null;
  direction: string | null;
  event_time: Date;
  utc: string | null;
  plate_color: string | null;
  vehicle_type: string | null;
  is_blacklisted: boolean;
  list_type: string | null;
  zone_name: string | null;
  camera_name: string | null;
  sighting_count?: number | null;
}
/** Một dòng duy nhất: mọi số đếm của màn (xem loadCounts). */
type CountRow = Partial<Record<string, number | null>>;

export interface PaginationMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

/** Số liệu tổng hợp theo bộ lọc hiện tại (không tính bộ lọc danh sách kiểm soát). */
export interface UnknownVehicleStats {
  total: number;
  controlled: number;
  distinctPlates: number;
  repeatPlates: number;
}

/** Số đếm cạnh từng lựa chọn của các ô lọc (mỗi ô bỏ qua chính bộ lọc của nó). */
export interface UnknownVehicleFacets {
  direction: { all: number; in: number; out: number };
  flag: { all: number; controlled: number; normal: number };
  view: { all: number; distinct: number; repeat: number };
}

// Hướng vào/ra: dữ liệu có thể là gateDirection (in/out) hoặc direction thô (enter/leave, ENTRY/EXIT).
const DIRECTION_SQL = `LOWER(COALESCE(iot_device_events.payload_json->>'gateDirection', iot_device_events.payload_json->>'direction'))`;
const DIRECTION_VALUES: Record<'in' | 'out', string[]> = {
  in: ['in', 'enter', 'entry'],
  out: ['out', 'leave', 'exit'],
};

export interface UnknownVehicleItem {
  /** iot_device_events.id — FE dùng để gọi GET ivss/device-events/:id/snapshot (404 nếu không có ảnh). */
  id: string;
  plateNumber: string | null;
  channelId: number | null;
  direction: string | null;
  eventTime: Date;
  utc: string | null;
  plateColor: string | null;
  vehicleType: string | null;
  /**
   * STT 19: true nếu biển nằm trong vehicle_control_list (active) TẠI thời điểm xe qua —
   * xem utils/control-list-flag.sql.ts (thay JOIN security_alerts cũ, vốn sai cho lượt sau).
   */
  isBlacklisted: boolean;
  /** vehicle_control_list.list_type ('blocklist' ưu tiên | 'watchlist'); null nếu isBlacklisted=false. */
  listType: string | null;
  zoneName: string | null;
  cameraName: string | null;
  /** Chỉ có khi gom theo biển (view=distinct|repeat): số lần biển xuất hiện trong phạm vi lọc. */
  sightingCount?: number;
}

/**
 * VehicleUnknownService (VUN-001 / UC6) — admin xem danh sách biển lạ (unmatched) đã ghi bởi UC5.
 *
 * Read-only: query iot_device_events (raw SQL, mirror face unmapped-review).
 * DATA-01 C1-isolation: CHỈ event_type='ivss_vehicle_event' AND payload_json->>'matchState'='unmatched'
 *   → KHÔNG nhiễm face. JSON path TOP-LEVEL (UC5 lưu top-level, KHÁC face extracted_fields).
 * SEC-03: bind tham số (from/to/limit/offset). SEC-01: KHÔNG imageBase64 (UC5 vốn không lưu).
 * KHÔNG dùng VehicleRegistrationService (raw query riêng).
 *
 * isBlacklisted/listType (STT 19, 2026-10-08): LATERAL vehicle_control_list theo biển +
 * thời điểm — fragment dùng chung với VehicleHistoryService (utils/control-list-flag.sql.ts).
 * KHÔNG đụng luồng ghi (onVehicleEvent()/evaluate()).
 */
@Injectable()
export class VehicleUnknownService {
  private readonly counts = new ShortCache<CountRow[]>(10_000);

  constructor(private readonly dataSource: DataSource) {}

  async listUnknown(query: ListUnknownVehiclesQueryDto): Promise<{
    items: UnknownVehicleItem[];
    meta: PaginationMeta;
    stats: UnknownVehicleStats;
    facets: UnknownVehicleFacets;
  }> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const offset = (page - 1) * limit;

    // WHERE base = literal (KHÔNG user input). Time-range build động → bind ($1, $2...).
    // `iot_device_events.` prefix BẮT BUỘC (KHÔNG chỉ để rõ ràng) — LATERAL
    // vehicle_control_list tham chiếu thẳng iot_device_events.*. Xem VehicleHistoryService.
    const params: unknown[] = [...VEHICLE_EVENT_TYPES];
    let where = `${NOT_PEDESTRIAN_SQL} AND iot_device_events.payload_json->>'matchState' = 'unmatched'`;
    if (query.from) {
      params.push(query.from);
      where += ` AND iot_device_events.event_time >= $${params.length}`;
    }
    if (query.to) {
      params.push(query.to);
      where += ` AND iot_device_events.event_time <= $${params.length}`;
    }
    const plateQuery = (query.q ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (plateQuery) {
      params.push(`%${plateQuery}%`);
      where += ` AND REGEXP_REPLACE(UPPER(COALESCE(iot_device_events.payload_json->>'plateNumber', '')), '[^A-Z0-9]', '', 'g') LIKE $${params.length}`;
    }
    const directionCondition = query.direction
      ? `${DIRECTION_SQL} = ANY($${params.push(DIRECTION_VALUES[query.direction])}::text[])`
      : 'TRUE';
    // Bộ lọc danh sách kiểm soát cần JOIN vehicle_control_list (cột vcl.list_type).
    const flagCondition =
      query.flag === 'controlled'
        ? 'vcl.list_type IS NOT NULL'
        : query.flag === 'normal'
          ? 'vcl.list_type IS NULL'
          : 'TRUE';
    const pageJoins = query.flag ? CONTROL_LIST_FLAG_JOIN : '';
    const pageWhere = `${where} AND ${directionCondition} AND ${flagCondition}`;

    // rows: thêm limit/offset SAU params động → bind index liên tục.
    const limitIdx = params.length + 1;
    const offsetIdx = params.length + 2;

    // Chế độ gom theo biển (thẻ "Biển số khác nhau" / "Xuất hiện nhiều lần"): mỗi biển 1 dòng —
    // lần xuất hiện gần nhất — kèm tổng số lần xuất hiện trong phạm vi bộ lọc hiện tại.
    const view = query.view;
    const pageSql = view
      ? `SELECT latest.id, latest.sighting_count FROM (
           SELECT DISTINCT ON (scoped.plate) scoped.id, scoped.event_time, scoped.sighting_count
             FROM (
               SELECT seen.*, COUNT(*) OVER (PARTITION BY seen.plate) AS sighting_count
                 FROM (
          ${vehicleArms(
            `iot_device_events.id, iot_device_events.event_time,
                  iot_device_events.payload_json->>'plateNumber' AS plate`,
            pageJoins,
            pageWhere,
          )}
                 ) seen
             ) scoped
            ${view === 'repeat' ? 'WHERE scoped.sighting_count > 1' : ''}
            ORDER BY scoped.plate, scoped.event_time DESC, scoped.id DESC
          ) latest
          ORDER BY latest.event_time DESC, latest.id DESC
          LIMIT $${limitIdx} OFFSET $${offsetIdx}`
      : vehiclePageSql(pageJoins, pageWhere, limitIdx, offsetIdx);

    const [countRows, rows]: [CountRow[], UnknownRow[]] = await Promise.all([
      this.loadCounts(where, directionCondition, flagCondition, params),
      this.dataSource.manager.query(
        `SELECT iot_device_events.id,
              iot_device_events.payload_json->>'plateNumber'        AS plate_number,
              (iot_device_events.payload_json->>'channelId')::int   AS channel_id,
              -- [FIX 2026-08-11, B4] Ưu tiên gateDirection (channel_direction_map, giá trị
              -- ĐÚNG dùng ghi gate_access_logs) — fallback direction (raw, eventAction) cho
              -- dữ liệu CŨ ghi trước fix này (mirror VehicleHistoryService).
              COALESCE(
                iot_device_events.payload_json->>'gateDirection',
                iot_device_events.payload_json->>'direction'
              )                                                     AS direction,
              iot_device_events.event_time,
              iot_device_events.payload_json->>'utc'                AS utc,
              iot_device_events.payload_json->>'plateColor'         AS plate_color,
              iot_device_events.payload_json->>'vehicleType'        AS vehicle_type,
              ${CONTROL_LIST_FLAG_COLUMNS}
              ,${view ? 'page_ids.sighting_count::int' : 'NULL::int'} AS sighting_count
              ,COALESCE(event_zone.zone_name, (SELECT z.zone_name
                  FROM system_configs sc
                  JOIN zones z ON z.id::text = sc.config_json->>(iot_device_events.payload_json->>'channelId')
                 WHERE sc.config_key = 'ivss.channel_zone_map'
                   AND sc.is_active = true
                   AND z.deleted_at IS NULL
                 LIMIT 1)) AS zone_name
              ,COALESCE((SELECT camera.camera_name
                  FROM system_configs sc
                  CROSS JOIN LATERAL jsonb_each_text(COALESCE(sc.config_json, '{}'::jsonb)) camera(camera_name, mapped_channel)
                 WHERE sc.config_key = 'hgvision.camera_channel_map'
                   AND sc.is_active = true
                   AND camera.mapped_channel = iot_device_events.payload_json->>'channelId'
                 LIMIT 1), NULLIF(anpr_device.device_name, '')) AS camera_name
         FROM (
          ${pageSql}
         ) page_ids
         JOIN iot_device_events ON iot_device_events.id = page_ids.id
         ${CONTROL_LIST_FLAG_JOIN}
         LEFT JOIN iot_devices anpr_device ON anpr_device.id = iot_device_events.device_id
         LEFT JOIN zones event_zone ON event_zone.id = iot_device_events.zone_id
                                   AND event_zone.deleted_at IS NULL
        ORDER BY iot_device_events.event_time DESC, iot_device_events.id DESC`,
        [...params, limit, offset],
      ),
    ]);

    const count = (key: string) => Number(countRows[0]?.[key] ?? 0);
    const total = count(
      view === 'distinct'
        ? 'plate_groups'
        : view === 'repeat'
          ? 'plate_groups_repeat'
          : 'total',
    );
    // Thẻ số liệu tính TRƯỚC bộ lọc danh sách kiểm soát, để thẻ "Thuộc danh sách kiểm soát"
    // luôn cho thấy tỷ lệ trên tổng.
    const stats: UnknownVehicleStats = {
      total: count('stat_total'),
      controlled: count('stat_controlled'),
      distinctPlates: count('distinct_plates'),
      repeatPlates: count('repeat_plates'),
    };
    // Số cạnh từng lựa chọn (faceted): mỗi ô đếm theo các bộ lọc KHÁC, bỏ qua chính nó.
    const facets: UnknownVehicleFacets = {
      direction: {
        all: count('dir_all'),
        in: count('dir_in'),
        out: count('dir_out'),
      },
      flag: {
        all: stats.total,
        controlled: stats.controlled,
        normal: Math.max(0, stats.total - stats.controlled),
      },
      view: {
        all: count('total'),
        distinct: count('view_distinct'),
        repeat: count('view_repeat'),
      },
    };

    return {
      stats,
      facets,
      items: rows.map((r) => ({
        id: r.id,
        plateNumber: r.plate_number,
        channelId: r.channel_id,
        direction: r.direction,
        eventTime: r.event_time,
        utc: r.utc,
        plateColor: r.plate_color,
        vehicleType: r.vehicle_type,
        isBlacklisted: r.is_blacklisted,
        listType: r.list_type,
        zoneName: r.zone_name,
        cameraName: r.camera_name,
        ...(view ? { sightingCount: Number(r.sighting_count ?? 1) } : {}),
      })),
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  }

  /**
   * Mọi số đếm của màn trong MỘT lần đọc: gom theo biển trước, mỗi biển mang số lượt của từng
   * phạm vi lọc (stat = chưa lọc danh sách kiểm soát, dir = chưa lọc hướng, full = lọc đủ).
   * Lượt không đọc được biển (plate NULL) có tính vào số lượt, không tính vào "biển số khác nhau".
   */
  private loadCounts(
    where: string,
    directionCondition: string,
    flagCondition: string,
    params: unknown[],
  ): Promise<CountRow[]> {
    const inList = (values: string[]) => values.map((v) => `'${v}'`).join(', ');
    const sql = `WITH seen AS (
          ${vehicleArms(
            `iot_device_events.payload_json->>'plateNumber' AS plate,
              ${DIRECTION_SQL} AS direction,
              vcl.list_type IS NOT NULL AS listed,
              COALESCE(${directionCondition}, false) AS dir_ok,
              ${flagCondition} AS flag_ok`,
            CONTROL_LIST_FLAG_JOIN,
            where,
          )}
         ), plates AS (
           SELECT plate,
                  COUNT(*) FILTER (WHERE dir_ok) AS stat_n,
                  COUNT(*) FILTER (WHERE dir_ok AND listed) AS controlled_n,
                  COUNT(*) FILTER (WHERE flag_ok) AS dir_n,
                  COUNT(*) FILTER (WHERE flag_ok AND direction IN (${inList(DIRECTION_VALUES.in)})) AS in_n,
                  COUNT(*) FILTER (WHERE flag_ok AND direction IN (${inList(DIRECTION_VALUES.out)})) AS out_n,
                  COUNT(*) FILTER (WHERE dir_ok AND flag_ok) AS full_n
             FROM seen
            GROUP BY plate
         )
         SELECT COALESCE(SUM(full_n), 0)::int AS total,
                COALESCE(SUM(stat_n), 0)::int AS stat_total,
                COALESCE(SUM(controlled_n), 0)::int AS stat_controlled,
                COUNT(plate) FILTER (WHERE stat_n > 0)::int AS distinct_plates,
                COUNT(plate) FILTER (WHERE stat_n > 1)::int AS repeat_plates,
                COALESCE(SUM(dir_n), 0)::int AS dir_all,
                COALESCE(SUM(in_n), 0)::int AS dir_in,
                COALESCE(SUM(out_n), 0)::int AS dir_out,
                COUNT(plate) FILTER (WHERE full_n > 0)::int AS view_distinct,
                COUNT(plate) FILTER (WHERE full_n > 1)::int AS view_repeat,
                COUNT(*) FILTER (WHERE full_n > 0)::int AS plate_groups,
                COUNT(*) FILTER (WHERE full_n > 1)::int AS plate_groups_repeat
           FROM plates`;
    return this.counts.get(JSON.stringify([sql, params]), () =>
      this.dataSource.manager.query(sql, params),
    );
  }
}
