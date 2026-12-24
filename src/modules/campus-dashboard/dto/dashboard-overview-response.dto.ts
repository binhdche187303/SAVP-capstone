export interface ZoneCoordinatesDto {
  lat: number;
  lng: number;
}

/** Số NGƯỜI đang có mặt; 'ok' chỉ khi khu có camera đếm người và số còn mới. */
export interface ZoneOccupancyDto {
  count: number | null;
  status: 'ok' | 'no_data';
}

export interface ZoneGateTrafficDto {
  entriesToday: number;
  exitsToday: number;
  /** Phần của xe trong hai số trên. */
  vehicleEntriesToday: number;
  vehicleExitsToday: number;
}

/** Lượt qua vạch đếm từ 0 giờ (gồm khách); một người qua nhiều camera tính nhiều lượt. */
export interface ZoneLineFlowDto {
  inToday: number;
  outToday: number;
}

export interface ZoneCameraStatusDto {
  online: number;
  offline: number;
  disabled: number;
  maintenance: number;
  overall: 'no_device' | 'online' | 'degraded' | 'offline';
}

export interface ZoneOverviewDto {
  zoneId: string;
  zoneCode: string;
  zoneName: string;
  zoneType: string;
  /** Toạ độ GPS từ `zones.latitude/longitude`; `null` khi zone chưa được đặt vị trí. */
  coordinates: ZoneCoordinatesDto | null;
  occupancy: ZoneOccupancyDto;
  /** `null` = hôm nay chưa có số liệu vạch đếm (khu không có vạch hoặc camera chưa gửi). */
  lineFlow: ZoneLineFlowDto | null;
  gateTraffic: ZoneGateTrafficDto;
  /** Lần gần nhất hôm nay khu có số liệu vạch đếm hoặc nhật ký cổng. */
  lastDataAt: string | null;
  cameraStatus: ZoneCameraStatusDto;
  /** Từng thiết bị gắn khu vực (để FE chỉ ra camera nào mất kết nối). */
  cameras: ZoneCameraDto[];
}

export interface ZoneCameraDto {
  id: string;
  name: string;
  code: string;
  status: string;
  lastSeenAt: string | null;
}

export interface FloorOverviewDto {
  floor: string | null;
  zones: ZoneOverviewDto[];
}

export interface BuildingOverviewDto {
  building: string | null;
  floors: FloorOverviewDto[];
}

export interface DashboardOverviewResponseDto {
  generatedAt: string;
  buildings: BuildingOverviewDto[];
}
