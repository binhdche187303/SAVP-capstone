export interface TrafficSeriesPointDto {
  zoneId: string;
  hourBucket: string;
  avgOccupancy: number;
  peakOccupancy: number;
  /** Tổng lượt qua vạch đếm (vào + ra) trong mốc thời gian này. */
  totalCount: number;
}

export interface ZoneHeatmapDto {
  zoneId: string;
  zoneName: string;
  building: string | null;
  floor: string | null;
  avgOccupancy: number;
  peakOccupancy: number;
  /** Tổng lượt qua vạch đếm (vào + ra) của khu trong cả khoảng thời gian. */
  totalCount: number;
  peakAt: string | null;
  relativeDensity: number;
  /** Toạ độ GPS từ `zones.latitude/longitude`; `null` khi zone chưa được đặt vị trí. */
  coordinates: { lat: number; lng: number } | null;
}

export interface TrafficResponseDto {
  series: TrafficSeriesPointDto[];
  heatmap: ZoneHeatmapDto[];
}
