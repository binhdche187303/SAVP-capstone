/**
 * ChannelMapConfigItemDto (F7) — 1 dòng trong GET /system-configurations/channel-maps.
 * `value`: object {channelId: uuid|direction} cho key kind='map', number cho
 * kind='threshold', `null` nếu key chưa từng được set (chưa có row trong system_configs
 * — code phía reader tự fallback default riêng, xem constant `description`).
 */
export class ChannelMapConfigItemDto {
  key: string;
  kind: 'map' | 'threshold';
  value: Record<string, string> | number | null;
  /** Giá trị đang được áp dụng, gồm giá trị dự phòng khi chưa cấu hình. */
  effectiveValue?: number;
  /** Phòng/khu vực đã xóa mà bản đồ còn trỏ tới: id → tên cũ (null nếu không còn dấu vết). */
  missing?: Record<string, string | null>;
  configGroup: string;
  description: string;
  updatedAt: Date | null;
}
