export interface GateTrafficTodayDto {
  entriesToday: number;
  exitsToday: number;
  vehicleEntriesToday: number;
  vehicleExitsToday: number;
}

export interface SecurityAlertsBySeverityDto {
  low: number;
  medium: number;
  high: number;
  critical: number;
}

export interface ZoneOccupancySummaryDto {
  totalCount: number;
  /** Khu có bất kỳ số liệu nào từ 0 giờ hôm nay. */
  zonesWithDataCount: number;
  totalZoneCount: number;
}

/** Số XE (theo biển) trong danh sách kiểm soát đã thấy hôm nay. */
export interface VehicleControlTodayDto {
  cars: number;
  blocklist: number;
  watchlist: number;
  /** Số biển đang bật kiểm soát. */
  listed: number;
}

export interface BusinessAdminSummaryResponseDto {
  gateTrafficToday: GateTrafficTodayDto;
  securityAlertsBySeverity: SecurityAlertsBySeverityDto;
  zoneOccupancy: ZoneOccupancySummaryDto;
  /** = `vehicleControlToday.cars`. */
  vehicleControlHitsToday: number;
  vehicleControlToday: VehicleControlTodayDto;
}
