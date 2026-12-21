import type { ZoneEntity } from '../entities/zone.entity.js';
import type { IoTDeviceEntity } from '../../iot/entities/iot-device.entity.js';
import {
  toIotDeviceResponse,
  type IotDeviceResponseDto,
} from '../../iot/dto/iot-device-response.dto.js';

/**
 * ZoneResponse (ZNC-001 / UC-90) — shape trả ra client, field snake_case.
 *
 * KHÔNG trả `deleted_at` (chi tiết nội bộ của soft-delete).
 *
 * BE-fix: `iot_devices` CHỈ được điền khi caller truyền `devices` vào
 * `toZoneResponse` (route GET /zones/:id — UC-93). Route GET /zones (list) không truyền
 * để tránh N+1 query — field này sẽ là `undefined` và bị lược khi serialize JSON.
 */
export interface ZoneResponse {
  id: string;
  zone_code: string;
  zone_name: string;
  zone_type: string;
  zone_category: string | null;
  building: string | null;
  floor: string | null;
  description: string | null;
  latitude: number | null;
  longitude: number | null;
  metadata_json: Record<string, unknown> | null;
  status: string;
  visitor_policy: string;
  created_at: Date;
  updated_at: Date;
  iot_devices?: IotDeviceResponseDto[];
}

export function toZoneResponse(
  entity: ZoneEntity,
  devices?: IoTDeviceEntity[],
): ZoneResponse {
  const response: ZoneResponse = {
    id: entity.id,
    zone_code: entity.zoneCode,
    zone_name: entity.zoneName,
    zone_type: entity.zoneType,
    zone_category: entity.zoneCategory ?? null,
    building: entity.building,
    floor: entity.floor,
    description: entity.description,
    latitude: entity.latitude ?? null,
    longitude: entity.longitude ?? null,
    metadata_json: entity.metadataJson,
    status: entity.status,
    visitor_policy: entity.visitorPolicy,
    created_at: entity.createdAt,
    updated_at: entity.updatedAt,
  };

  if (devices) {
    response.iot_devices = devices.map(toIotDeviceResponse);
  }

  return response;
}
