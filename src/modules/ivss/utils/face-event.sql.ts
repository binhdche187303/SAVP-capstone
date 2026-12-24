/** Lượt camera nhận diện khuôn mặt trong `iot_device_events` (alias `e`). */
export const FACE_EVENT_TYPE = 'ivss_face_event';
/**
 * Người quen = nhận ra danh tính. Không dùng matchState: khu vực có cả camera phòng, ở đó người quen
 * đi ngang mà không dự họp mang 'unmatched_identity'.
 */
export const KNOWN_FACE_SQL = `NULLIF(e.payload_json->>'userId', '') IS NOT NULL`;
export const STRANGER_FACE_SQL = `NULLIF(e.payload_json->>'userId', '') IS NULL`;
