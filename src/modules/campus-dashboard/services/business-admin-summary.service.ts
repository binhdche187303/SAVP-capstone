import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { SecurityAlertEntity } from '../../alerts/entities/security-alert.entity.js';
import { CampusDashboardRepository } from '../repositories/campus-dashboard.repository.js';
import { resolveOccupancyStatus } from '../utils/resolve-occupancy-status.util.js';
import { startOfVnDay } from '../utils/start-of-vn-day.util.js';
import type { ZoneEntity } from '../../zones/entities/zone.entity.js';
import type {
  BusinessAdminSummaryResponseDto,
  GateTrafficTodayDto,
  SecurityAlertsBySeverityDto,
  ZoneOccupancySummaryDto,
} from '../dto/business-admin-summary-response.dto.js';

/**
 * BusinessAdminSummaryService (CDB-RS-001) — dashboard tổng hợp toàn tổ chức cho
 * BUSINESS_ADMIN/SYSTEM_ADMIN. Module 100% READ-ONLY (DATA-01).
 *
 * ARCH-02: KHÔNG import `AlertsModule` — chỉ inject `SecurityAlertEntity` trực tiếp
 * (đọc read-only, không đụng file nào trong `src/modules/alerts/`).
 */
@Injectable()
export class BusinessAdminSummaryService {
  constructor(
    private readonly repo: CampusDashboardRepository,
    @InjectRepository(SecurityAlertEntity)
    private readonly alertRepo: Repository<SecurityAlertEntity>,
  ) {}

  async getSummary(): Promise<BusinessAdminSummaryResponseDto> {
    const now = new Date();
    const todayStart = startOfVnDay(now);
    const zones = await this.repo.loadZoneHierarchy({});

    const [
      gateTrafficToday,
      securityAlertsBySeverity,
      zoneOccupancy,
      vehicleControlToday,
    ] = await Promise.all([
      this.computeGateTrafficToday(zones, todayStart),
      this.computeSecurityAlertsBySeverity(todayStart),
      this.computeZoneOccupancy(zones, now, todayStart),
      this.repo.loadVehicleControlSince(todayStart),
    ]);

    return {
      gateTrafficToday,
      securityAlertsBySeverity,
      zoneOccupancy,
      vehicleControlHitsToday: vehicleControlToday.cars,
      vehicleControlToday,
    };
  }

  private async computeGateTrafficToday(
    zones: ZoneEntity[],
    todayStart: Date,
  ): Promise<GateTrafficTodayDto> {
    const byZone = await this.repo.loadGateTrafficToday(
      zones.map((z) => z.id),
      todayStart,
    );
    const total: GateTrafficTodayDto = {
      entriesToday: 0,
      exitsToday: 0,
      vehicleEntriesToday: 0,
      vehicleExitsToday: 0,
    };
    for (const g of byZone.values()) {
      total.entriesToday += g.entries;
      total.exitsToday += g.exits;
      total.vehicleEntriesToday += g.vehicleEntries;
      total.vehicleExitsToday += g.vehicleExits;
    }
    return total;
  }

  /** GROUP BY severity trong ngày — luôn đủ 4 key kể cả khi DB không có alert mức đó. */
  private async computeSecurityAlertsBySeverity(
    todayStart: Date,
  ): Promise<SecurityAlertsBySeverityDto> {
    const rows: Array<{ severity: string; count: string }> =
      await this.alertRepo
        .createQueryBuilder('sa')
        .select('sa.severity', 'severity')
        .addSelect('COUNT(*)', 'count')
        .where('sa.triggeredAt >= :todayStart', { todayStart })
        .groupBy('sa.severity')
        .getRawMany();

    const result: SecurityAlertsBySeverityDto = {
      low: 0,
      medium: 0,
      high: 0,
      critical: 0,
    };
    for (const row of rows) {
      if (row.severity in result) {
        result[row.severity as keyof SecurityAlertsBySeverityDto] = Number(
          row.count,
        );
      }
    }
    return result;
  }

  /**
   * `zonesWithDataCount`: khu có số liệu bất kỳ từ đầu ngày. `totalCount`: tổng số người ở các
   * khu có camera đếm người và số còn mới (lượt qua vạch không tính là người có mặt).
   */
  private async computeZoneOccupancy(
    zones: ZoneEntity[],
    now: Date,
    todayStart: Date,
  ): Promise<ZoneOccupancySummaryDto> {
    const zoneIds = zones.map((z) => z.id);
    const stalenessMinutes = await this.repo.loadStalenessMinutes();
    const [devices, latest, zonesWithDataCount] = await Promise.all([
      this.repo.loadDevicesByZone(zoneIds),
      this.repo.loadLatestOccupancy(
        zoneIds,
        new Date(now.getTime() - stalenessMinutes * 60_000),
      ),
      this.repo.countZonesWithDataSince(todayStart),
    ]);

    let totalCount = 0;
    for (const zone of zones) {
      const occupancy = resolveOccupancyStatus(
        devices.filter((d) => d.zoneId === zone.id),
        latest.get(zone.id) ?? null,
        stalenessMinutes,
        now,
      );
      if (occupancy.status === 'ok') totalCount += occupancy.count ?? 0;
    }

    return { totalCount, zonesWithDataCount, totalZoneCount: zones.length };
  }
}
