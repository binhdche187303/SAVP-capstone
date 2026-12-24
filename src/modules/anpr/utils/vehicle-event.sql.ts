/**
 * Mảnh SQL dùng chung cho các màn đọc lượt xe (VehicleHistoryService, VehicleUnknownService).
 *
 * Nguyên tắc để đọc nhanh khi bảng sự kiện lớn dần:
 * - Mỗi loại sự kiện là một nhánh UNION ALL riêng → DB dùng được index theo từng loại.
 * - Cấu hình cổng/camera tra MỘT lần cho cả câu (ARRAY(...)), không tra lại cho từng lượt xe.
 * - Cắt lấy id của đúng một trang trước, rồi mới dò tên chủ xe, cổng, camera cho trang đó.
 *
 * Bảng iot_device_events KHÔNG đặt alias (control-list-flag.sql.ts tham chiếu thẳng tên bảng).
 */
export const VEHICLE_EVENT_TYPES = [
  'ivss_vehicle_event',
  'camera_vehicle_event',
];

/**
 * Camera nhận diện cả người đi bộ (vehicleType = 'pedestrian') — không có biển số nên loại khỏi
 * mọi màn kiểm soát xe (danh sách, số đếm, phân trang). Chuỗi cố định, không có input người dùng.
 */
export const NOT_PEDESTRIAN_SQL = `LOWER(COALESCE(iot_device_events.payload_json->>'vehicleType', '')) <> 'pedestrian'`;

/** Mỗi loại sự kiện xe ($1, $2) một nhánh, cùng cột, cùng điều kiện. `tail`: ORDER BY / LIMIT riêng nhánh. */
export function vehicleArms(
  columns: string,
  joins: string,
  where: string,
  tail = '',
): string {
  return VEHICLE_EVENT_TYPES.map(
    (_, i) => `(SELECT ${columns}
             FROM iot_device_events
             ${joins}
            WHERE iot_device_events.event_type = $${i + 1} AND ${where}
            ${tail})`,
  ).join(`
          UNION ALL
          `);
}

/** Id của đúng một trang, mới nhất trước. Bind: $limitIdx, $offsetIdx. */
export function vehiclePageSql(
  joins: string,
  where: string,
  limitIdx: number,
  offsetIdx: number,
): string {
  const arms = vehicleArms(
    'iot_device_events.id, iot_device_events.event_time',
    joins,
    where,
    `ORDER BY event_time DESC, id DESC
            LIMIT ($${limitIdx}::bigint + $${offsetIdx}::bigint)`,
  );
  return `SELECT found.id FROM (
          ${arms}
          ) found
          ORDER BY found.event_time DESC, found.id DESC
          LIMIT $${limitIdx} OFFSET $${offsetIdx}`;
}

/** channel → tên camera; một kênh có nhiều tên thì lấy tên đầu theo bảng chữ cái. */
export const CHANNEL_CAMERA_SQL = `SELECT DISTINCT ON (camera.mapped_channel) camera.mapped_channel, camera.camera_name
    FROM system_configs sc
    CROSS JOIN LATERAL jsonb_each_text(COALESCE(sc.config_json, '{}'::jsonb)) camera(camera_name, mapped_channel)
   WHERE sc.config_key = 'hgvision.camera_channel_map' AND sc.is_active = true
   ORDER BY camera.mapped_channel, camera.camera_name`;

/** channel → khu vực còn dùng. */
export const CHANNEL_ZONE_SQL = `SELECT channel_zone.channel, z.id AS zone_id, z.zone_type
    FROM system_configs sc
    CROSS JOIN LATERAL jsonb_each_text(COALESCE(sc.config_json, '{}'::jsonb)) channel_zone(channel, zone_id)
    JOIN zones z ON z.id::text = channel_zone.zone_id AND z.deleted_at IS NULL
   WHERE sc.config_key = 'ivss.channel_zone_map' AND sc.is_active = true`;
