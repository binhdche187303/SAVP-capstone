import {
  filterWhere,
  type FilterSelection,
} from '../../../common/utils/filter-selection.js';
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, IsNull, Repository } from 'typeorm';
import { ZoneEntity } from '../../zones/entities/zone.entity.js';
import { IoTDeviceEntity } from '../../iot/entities/iot-device.entity.js';
import { SystemConfigEntity } from '../../administration/entities/system-config.entity.js';
import type { LatestOccupancy } from '../utils/resolve-occupancy-status.util.js';

const STALENESS_CONFIG_GROUP = 'campus_dashboard';
const STALENESS_CONFIG_KEY = 'campus_dashboard.occupancy_staleness_minutes';
const DEFAULT_STALENESS_MINUTES = 15;

export interface ZoneHierarchyFilter {
  building?: FilterSelection<string>;
  floor?: FilterSelection<string>;
}

/**
 * Nguồn ghi `zone_presence_events` (event_type='count') của vạch đếm HGVision: `occupancy_count`
 * là SỐ LƯỢT QUA VẠCH trong khoảng 1 phút, không phải số người đang có mặt.
 */
const LINE_COUNT_SOURCE = 'hgvision_counting';

/** Lượt qua vạch đếm từ đầu ngày. Một người qua nhiều camera được tính nhiều lượt. */
export interface ZoneLineFlow {
  inToday: number;
  outToday: number;
  lastAt: Date;
}

/** Nhật ký cổng từ đầu ngày; phần lớn là xe (biển số). */
export interface ZoneGateTraffic {
  entries: number;
  exits: number;
  vehicleEntries: number;
  vehicleExits: number;
  lastAt: Date;
}

/** Xe thuộc danh sách kiểm soát đã thấy trong ngày (đếm theo biển, không theo lượt). */
export interface VehicleControlToday {
  cars: number;
  blocklist: number;
  watchlist: number;
  /** Số biển đang bật kiểm soát. */
  listed: number;
}

/**
 * CampusDashboardRepository (CDB-001 / UC-126) — helper query DÙNG CHUNG cho UC-126/119/120.
 *
 * Module `campus-dashboard` tự `forFeature` lại entity của `zones`/`iot` (KHÔNG import
 * `ZonesModule`/`IotModule` — mirror lý do đã dùng ở `restricted-zone`/`crowd-alert`: tránh
 * kéo theo provider/controller không cần, tránh rủi ro vòng phụ thuộc).
 */
@Injectable()
export class CampusDashboardRepository {
  constructor(
    @InjectRepository(ZoneEntity)
    private readonly zoneRepo: Repository<ZoneEntity>,
    @InjectRepository(IoTDeviceEntity)
    private readonly deviceRepo: Repository<IoTDeviceEntity>,
    private readonly dataSource: DataSource,
  ) {}

  async loadZoneHierarchy(filter: ZoneHierarchyFilter): Promise<ZoneEntity[]> {
    const where: Record<string, unknown> = { deletedAt: IsNull() };
    if (filter.building) where.building = filterWhere(filter.building);
    if (filter.floor) where.floor = filterWhere(filter.floor);

    return this.zoneRepo.find({
      where,
      order: { building: 'ASC', floor: 'ASC', zoneName: 'ASC' },
    });
  }

  /**
   * Số NGƯỜI đang có mặt gần nhất của từng khu, từ camera đếm người (IVSS). Bỏ dòng của vạch
   * đếm HGVision vì đó là lượt đi qua. `since` giới hạn phần nhật ký phải đọc.
   */
  async loadLatestOccupancy(
    zoneIds: string[],
    since: Date,
  ): Promise<Map<string, LatestOccupancy>> {
    if (zoneIds.length === 0) return new Map();
    const rows: Array<{
      zone_id: string;
      occupancy_count: number | null;
      event_time: Date;
    }> = await this.dataSource.query(
      `SELECT DISTINCT ON (zone_id) zone_id, occupancy_count, event_time
         FROM zone_presence_events
        WHERE zone_id = ANY($1::uuid[])
          AND event_type = 'count'
          AND event_time >= $2
          AND metadata_json->>'source' IS DISTINCT FROM '${LINE_COUNT_SOURCE}'
        ORDER BY zone_id, event_time DESC`,
      [zoneIds, since],
    );
    return new Map(
      rows.map((r) => [
        r.zone_id,
        { occupancyCount: r.occupancy_count, eventTime: r.event_time },
      ]),
    );
  }

  /** Khu không có dòng nào từ `since` thì không có trong Map (khác với "0 lượt"). */
  async loadLineFlowToday(
    zoneIds: string[],
    since: Date,
  ): Promise<Map<string, ZoneLineFlow>> {
    if (zoneIds.length === 0) return new Map();
    const rows: Array<{
      zone_id: string;
      in_today: string;
      out_today: string;
      last_at: Date;
    }> = await this.dataSource.query(
      `SELECT zone_id,
              COALESCE(SUM((metadata_json->>'inCount')::int), 0) AS in_today,
              COALESCE(SUM((metadata_json->>'outCount')::int), 0) AS out_today,
              MAX(event_time) AS last_at
         FROM zone_presence_events
        WHERE zone_id = ANY($1::uuid[])
          AND event_type = 'count'
          AND event_time >= $2
          AND metadata_json->>'source' = '${LINE_COUNT_SOURCE}'
        GROUP BY zone_id`,
      [zoneIds, since],
    );
    return new Map(
      rows.map((r) => [
        r.zone_id,
        {
          inToday: Number(r.in_today),
          outToday: Number(r.out_today),
          lastAt: r.last_at,
        },
      ]),
    );
  }

  async loadGateTrafficToday(
    zoneIds: string[],
    since: Date,
  ): Promise<Map<string, ZoneGateTraffic>> {
    if (zoneIds.length === 0) return new Map();
    const rows: Array<{
      zone_id: string;
      entries: string;
      exits: string;
      vehicle_entries: string;
      vehicle_exits: string;
      last_at: Date;
    }> = await this.dataSource.query(
      `SELECT zone_id,
              COUNT(*) FILTER (WHERE direction = 'enter') AS entries,
              COUNT(*) FILTER (WHERE direction = 'leave') AS exits,
              COUNT(*) FILTER (WHERE direction = 'enter' AND is_vehicle) AS vehicle_entries,
              COUNT(*) FILTER (WHERE direction = 'leave' AND is_vehicle) AS vehicle_exits,
              MAX(access_time) AS last_at
         FROM (
           SELECT zone_id, direction, access_time,
                  (plate_number IS NOT NULL OR vehicle_registration_id IS NOT NULL) AS is_vehicle
             FROM gate_access_logs
            WHERE zone_id = ANY($1::uuid[]) AND access_time >= $2
         ) g
        GROUP BY zone_id`,
      [zoneIds, since],
    );
    return new Map(
      rows.map((r) => [
        r.zone_id,
        {
          entries: Number(r.entries),
          exits: Number(r.exits),
          vehicleEntries: Number(r.vehicle_entries),
          vehicleExits: Number(r.vehicle_exits),
          lastAt: r.last_at,
        },
      ]),
    );
  }

  /** Số khu có bất kỳ số liệu nào (vạch đếm, bắt gặp, nhật ký cổng) từ `since`. */
  async countZonesWithDataSince(since: Date): Promise<number> {
    const rows: Array<{ total: string }> = await this.dataSource.query(
      `SELECT COUNT(*) AS total
         FROM zones z
        WHERE z.deleted_at IS NULL
          AND (
            EXISTS (SELECT 1 FROM zone_presence_events e
                     WHERE e.zone_id = z.id AND e.event_time >= $1)
            OR EXISTS (SELECT 1 FROM gate_access_logs g
                        WHERE g.zone_id = z.id AND g.access_time >= $1)
          )`,
      [since],
    );
    return Number(rows[0]?.total ?? 0);
  }

  /**
   * Xe trong danh sách kiểm soát đã thấy từ `since`. KHÔNG đếm theo ngày tạo cảnh báo: xe
   * quay lại khi cảnh báo cũ còn mở chỉ cộng dồn vào cảnh báo đó, ngày tạo giữ nguyên, nên
   * đếm theo ngày tạo luôn thiếu. Lấy từ nhật ký cổng, cộng cảnh báo được thấy lại (xe qua
   * camera không phải cổng). Biển nằm ở cả hai danh sách tính là "chặn".
   */
  async loadVehicleControlSince(since: Date): Promise<VehicleControlToday> {
    const rows: Array<{
      cars: string;
      blocklist: string;
      watchlist: string;
      listed: string;
    }> = await this.dataSource.query(
      `WITH seen AS (
         SELECT g.plate_number AS plate, l.list_type
           FROM gate_access_logs g
           JOIN vehicle_control_list l
             ON l.plate_number = g.plate_number AND l.active AND l.deleted_at IS NULL
          WHERE g.access_time >= $1
         UNION ALL
         SELECT a.dedupe_key, a.payload_json->>'listType'
           FROM security_alerts a
          WHERE a.alert_type = 'vehicle_control_match'
            AND a.last_seen_at >= $1
       ), cars AS (
         SELECT plate, COALESCE(BOOL_OR(list_type = 'blocklist'), false) AS blocked
           FROM seen GROUP BY plate
       )
       SELECT COUNT(*) AS cars,
              COUNT(*) FILTER (WHERE blocked) AS blocklist,
              COUNT(*) FILTER (WHERE NOT blocked) AS watchlist,
              (SELECT COUNT(DISTINCT plate_number) FROM vehicle_control_list
                WHERE active AND deleted_at IS NULL) AS listed
         FROM cars`,
      [since],
    );
    const r = rows[0];
    return {
      cars: Number(r?.cars ?? 0),
      blocklist: Number(r?.blocklist ?? 0),
      watchlist: Number(r?.watchlist ?? 0),
      listed: Number(r?.listed ?? 0),
    };
  }

  async loadDevicesByZone(zoneIds: string[]): Promise<IoTDeviceEntity[]> {
    if (zoneIds.length === 0) return [];
    return this.deviceRepo.find({ where: { zoneId: In(zoneIds) } });
  }

  /** Fallback code-side nếu chưa có dòng cấu hình — KHÔNG tự seed dòng mặc định (mirror UC-116). */
  async loadStalenessMinutes(): Promise<number> {
    const repo = this.dataSource.getRepository(SystemConfigEntity);
    const existing = await repo.findOne({
      where: {
        configGroup: STALENESS_CONFIG_GROUP,
        configKey: STALENESS_CONFIG_KEY,
      },
    });
    if (existing?.configValue) {
      const parsed = Number(existing.configValue);
      if (!Number.isNaN(parsed) && parsed > 0) return parsed;
    }
    return DEFAULT_STALENESS_MINUTES;
  }
}
