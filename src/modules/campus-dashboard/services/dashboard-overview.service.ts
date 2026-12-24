import { Injectable } from '@nestjs/common';
import {
  CampusDashboardRepository,
  type ZoneGateTraffic,
  type ZoneLineFlow,
} from '../repositories/campus-dashboard.repository.js';
import {
  resolveOccupancyStatus,
  type LatestOccupancy,
} from '../utils/resolve-occupancy-status.util.js';
import { startOfVnDay } from '../utils/start-of-vn-day.util.js';
import { resolveCameraStatus } from '../utils/resolve-camera-status.util.js';
import { toZoneCoordinates } from '../utils/to-zone-coordinates.util.js';
import type { QueryDashboardOverviewDto } from '../dto/query-dashboard-overview.dto.js';
import type {
  BuildingOverviewDto,
  DashboardOverviewResponseDto,
  FloorOverviewDto,
  ZoneOverviewDto,
} from '../dto/dashboard-overview-response.dto.js';
import type { ZoneEntity } from '../../zones/entities/zone.entity.js';
import type { IoTDeviceEntity } from '../../iot/entities/iot-device.entity.js';

interface ZoneNumbers {
  occupancy: Map<string, LatestOccupancy>;
  lineFlow: Map<string, ZoneLineFlow>;
  gate: Map<string, ZoneGateTraffic>;
}

/**
 * DashboardOverviewService (CDB-001 / UC-126) — tổng hợp JSON phân cấp Tòa→Tầng→Zone.
 * Module 100% READ-ONLY (DATA-01) — không INSERT/UPDATE/DELETE bảng nào.
 */
@Injectable()
export class DashboardOverviewService {
  constructor(private readonly repo: CampusDashboardRepository) {}

  async getOverview(
    query: QueryDashboardOverviewDto,
  ): Promise<DashboardOverviewResponseDto> {
    const now = new Date();
    const zones = await this.repo.loadZoneHierarchy({
      building: query.building,
      floor: query.floor,
    });

    if (zones.length === 0) {
      return { generatedAt: now.toISOString(), buildings: [] };
    }

    const stalenessMinutes = await this.repo.loadStalenessMinutes();
    const zoneIds = zones.map((z) => z.id);
    const todayStart = startOfVnDay(now);
    const [devices, occupancy, lineFlow, gate] = await Promise.all([
      this.repo.loadDevicesByZone(zoneIds),
      this.repo.loadLatestOccupancy(
        zoneIds,
        new Date(now.getTime() - stalenessMinutes * 60_000),
      ),
      this.repo.loadLineFlowToday(zoneIds, todayStart),
      this.repo.loadGateTrafficToday(zoneIds, todayStart),
    ]);

    const zoneOverviews = zones.map((zone) =>
      this.buildZoneOverview(
        zone,
        devices,
        { occupancy, lineFlow, gate },
        stalenessMinutes,
        now,
      ),
    );

    return {
      generatedAt: now.toISOString(),
      buildings: this.groupByBuildingFloor(zones, zoneOverviews),
    };
  }

  private buildZoneOverview(
    zone: ZoneEntity,
    allDevices: IoTDeviceEntity[],
    numbers: ZoneNumbers,
    stalenessMinutes: number,
    now: Date,
  ): ZoneOverviewDto {
    const devicesInZone = allDevices.filter((d) => d.zoneId === zone.id);
    const occupancy = resolveOccupancyStatus(
      devicesInZone,
      numbers.occupancy.get(zone.id) ?? null,
      stalenessMinutes,
      now,
    );
    const cameraStatus = resolveCameraStatus(devicesInZone);
    const flow = numbers.lineFlow.get(zone.id);
    const gate = numbers.gate.get(zone.id);
    const lastDataMs = Math.max(
      flow?.lastAt.getTime() ?? 0,
      gate?.lastAt.getTime() ?? 0,
    );

    return {
      zoneId: zone.id,
      zoneCode: zone.zoneCode,
      zoneName: zone.zoneName,
      zoneType: zone.zoneType,
      coordinates: toZoneCoordinates(zone),
      occupancy,
      lineFlow: flow
        ? { inToday: flow.inToday, outToday: flow.outToday }
        : null,
      gateTraffic: {
        entriesToday: gate?.entries ?? 0,
        exitsToday: gate?.exits ?? 0,
        vehicleEntriesToday: gate?.vehicleEntries ?? 0,
        vehicleExitsToday: gate?.vehicleExits ?? 0,
      },
      lastDataAt: lastDataMs ? new Date(lastDataMs).toISOString() : null,
      cameraStatus,
      cameras: devicesInZone.map((d) => ({
        id: d.id,
        name: d.deviceName,
        code: d.deviceCode,
        status: d.status,
        lastSeenAt: d.lastSeenAt ? new Date(d.lastSeenAt).toISOString() : null,
      })),
    };
  }

  private groupByBuildingFloor(
    zones: ZoneEntity[],
    overviews: ZoneOverviewDto[],
  ): BuildingOverviewDto[] {
    const overviewByZoneId = new Map(overviews.map((o) => [o.zoneId, o]));
    const buildingMap = new Map<
      string | null,
      Map<string | null, ZoneOverviewDto[]>
    >();

    for (const zone of zones) {
      const overview = overviewByZoneId.get(zone.id);
      if (!overview) continue;

      if (!buildingMap.has(zone.building)) {
        buildingMap.set(zone.building, new Map());
      }
      const floorMap = buildingMap.get(zone.building)!;
      if (!floorMap.has(zone.floor)) {
        floorMap.set(zone.floor, []);
      }
      floorMap.get(zone.floor)!.push(overview);
    }

    const buildings: BuildingOverviewDto[] = [];
    for (const [building, floorMap] of buildingMap) {
      const floors: FloorOverviewDto[] = [];
      for (const [floor, zoneList] of floorMap) {
        floors.push({ floor, zones: zoneList });
      }
      buildings.push({ building, floors });
    }
    return buildings;
  }
}
