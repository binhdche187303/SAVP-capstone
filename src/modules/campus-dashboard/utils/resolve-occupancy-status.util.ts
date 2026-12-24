import {
  IoTDeviceEntity,
  IoTDeviceStatus,
  IoTDeviceType,
} from '../../iot/entities/iot-device.entity.js';

/** CDB-001 §2.3: thiết bị loại này CÓ heartbeat cập nhật `status` tự động (mirror CLAUDE.md 11.2). */
export const HEARTBEAT_DEVICE_TYPES: IoTDeviceType[] = [
  IoTDeviceType.FACE_SERVER,
  IoTDeviceType.DOOR_CAMERA,
];

export interface OccupancyResult {
  status: 'ok' | 'no_data';
  count: number | null;
}

/** Số người đếm được gần nhất của một khu (nguồn đếm người thật, không phải lượt qua vạch). */
export interface LatestOccupancy {
  occupancyCount: number | null;
  eventTime: Date;
}

/**
 * resolveOccupancyStatus (CDB-001 / UC-126 §2.3) — 'ok' chỉ khi có số đếm còn mới (trong
 * `stalenessMinutes`) VÀ camera của khu không mất kết nối hết. Camera online mà chưa có số,
 * hoặc số đã cũ, đều là 'no_data': camera sống không có nghĩa là con số còn đúng.
 *
 * `count` trả giá trị đếm mới nhất tìm được — KHÔNG tự ý trả 0 khi chưa từng có event (R4).
 */
export function resolveOccupancyStatus(
  devicesInZone: IoTDeviceEntity[],
  latest: LatestOccupancy | null,
  stalenessMinutes: number,
  now: Date,
): OccupancyResult {
  if (!latest) return { status: 'no_data', count: null };

  const heartbeatDevices = devicesInZone.filter((d) =>
    HEARTBEAT_DEVICE_TYPES.includes(d.deviceType),
  );
  const allOffline =
    heartbeatDevices.length > 0 &&
    !heartbeatDevices.some((d) => d.status === IoTDeviceStatus.ONLINE);
  const ageMinutes = (now.getTime() - latest.eventTime.getTime()) / 60000;

  return {
    status: !allOffline && ageMinutes <= stalenessMinutes ? 'ok' : 'no_data',
    count: latest.occupancyCount,
  };
}
