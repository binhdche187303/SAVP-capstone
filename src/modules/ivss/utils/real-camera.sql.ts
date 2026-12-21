/**
 * Sự kiện HGVision/IVSS đều ghi dưới MỘT thiết bị cầu nối (device_type ivss_bridge / hgvision_bridge,
 * tên kiểu "HGVision Camera API Bridge") ⇒ JOIN thẳng iot_devices theo e.device_id chỉ ra tên cầu nối.
 * Camera thật nằm trong payload: `cameraName` (tên camera bên HGVision, vd T1-6) hoặc `channelId`
 * (tra ngược qua hgvision.camera_channel_map). Từ tên đó tìm thiết bị thật trong iot_devices
 * (metadata_json.camera_name / device_code / device_name) để lấy TÊN ĐÃ ĐẶT.
 *
 * Trả 2 LATERAL JOIN: `${alias}n.camera_name` (tên HGVision) và `${alias}` (thiết bị thật: id,
 * device_code, device_name, zone_id). Dùng `realCameraSelect` để lấy cột hiển thị đã gộp fallback.
 *
 * @param alias      tiền tố bí danh, vd 'rc'
 * @param payloadRef biểu thức payload_json của sự kiện, vd 'e.payload_json'
 * @param deviceRef  bí danh bảng iot_devices của thiết bị ghi sự kiện (cầu nối hoặc camera thật)
 */
export function realCameraJoin(alias: string, payloadRef: string, deviceRef: string): string {
  return `
         LEFT JOIN LATERAL (
           SELECT COALESCE(
                    NULLIF(trim(${payloadRef}->>'cameraName'), ''),
                    (SELECT m.key
                       FROM system_configs sc
                      CROSS JOIN LATERAL jsonb_each_text(CASE WHEN jsonb_typeof(sc.config_json) = 'object'
                                                              THEN sc.config_json ELSE '{}'::jsonb END) m
                      WHERE sc.config_key = 'hgvision.camera_channel_map' AND sc.is_active = true
                        AND m.value = ${payloadRef}->>'channelId'
                      ORDER BY m.key LIMIT 1)) AS camera_name
            WHERE ${deviceRef}.id IS NULL OR ${deviceRef}.device_type IN ('ivss_bridge', 'hgvision_bridge')
         ) ${alias}n ON true
         LEFT JOIN LATERAL (
           SELECT rd.id, rd.device_code, rd.device_name, rd.zone_id
             FROM iot_devices rd
            WHERE ${alias}n.camera_name IS NOT NULL
              AND rd.device_type NOT IN ('ivss_bridge', 'hgvision_bridge')
              AND lower(trim(${alias}n.camera_name)) IN (lower(trim(rd.metadata_json->>'camera_name')),
                                                         lower(trim(rd.device_code)), lower(trim(rd.device_name)))
            ORDER BY (lower(trim(rd.metadata_json->>'camera_name')) = lower(trim(${alias}n.camera_name))) DESC NULLS LAST,
                     rd.created_at
            LIMIT 1) ${alias} ON true`;
}

/**
 * Cột hiển thị camera sau {@link realCameraJoin}: ưu tiên thiết bị thật, rồi tên HGVision, rồi thiết bị ghi.
 * Không bao giờ trả tên cầu nối: không tra được camera thì code/name = NULL (FE hiện "chưa xác định").
 */
export function realCameraSelect(alias: string, deviceRef: string): string {
  return `COALESCE(${alias}.id, ${deviceRef}.id)  AS device_id,
              CASE WHEN ${alias}.id IS NOT NULL THEN ${alias}.device_code
                   WHEN ${alias}n.camera_name IS NOT NULL THEN NULL
                   WHEN ${deviceRef}.device_type IN ('ivss_bridge', 'hgvision_bridge') THEN NULL
                   ELSE ${deviceRef}.device_code END AS device_code,
              CASE WHEN ${alias}.id IS NOT NULL THEN COALESCE(NULLIF(${alias}.device_name, ''), ${alias}n.camera_name)
                   WHEN ${alias}n.camera_name IS NOT NULL THEN ${alias}n.camera_name
                   WHEN ${deviceRef}.device_type IN ('ivss_bridge', 'hgvision_bridge') THEN NULL
                   ELSE ${deviceRef}.device_name END AS device_name`;
}
