import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Bù khu vực cho các lượt đã ghi của camera phòng.
 *
 * Camera phòng nằm ở ivss.channel_room_map nên bị gỡ khỏi ivss.channel_presence_zone_map. Trước bản này,
 * khu vực của sự kiện chỉ lấy từ map sau, nên từ lúc camera được gán phòng (tầng 1 Tòa A: 21/12/2026)
 * mọi lượt của nó có zone_id trống: nhật ký ra/vào và hiện diện của khu vực đó không có dữ liệu.
 * Nay lấy theo khu vực khai trên chính camera, giống cách ghi mới trong IvssPresenceIngestionService.
 */
const MARK = '20261224000003';

const obj = `jsonb_each_text(CASE WHEN jsonb_typeof(sc.config_json) = 'object' THEN sc.config_json ELSE '{}'::jsonb END)`;

export class RestoreZoneOfRoomCameraEvents20261224000003 implements MigrationInterface {
  name = 'RestoreZoneOfRoomCameraEvents20261224000003';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TEMP TABLE tmp_camera_zone ON COMMIT DROP AS
      SELECT DISTINCT ON (m.channel) m.channel, z.id AS zone_id
        FROM system_configs sc
        CROSS JOIN LATERAL ${obj} m(camera_name, channel)
        JOIN iot_devices d
          ON lower(trim(m.camera_name)) IN (lower(trim(d.metadata_json->>'camera_name')),
                                            lower(trim(d.device_code)), lower(trim(d.device_name)))
         AND d.device_type NOT IN ('ivss_bridge', 'hgvision_bridge')
        JOIN zones z ON z.id = d.zone_id AND z.deleted_at IS NULL
       WHERE sc.config_key = 'hgvision.camera_channel_map' AND sc.is_active = true
       ORDER BY m.channel,
                (lower(trim(d.metadata_json->>'camera_name')) = lower(trim(m.camera_name))) DESC NULLS LAST,
                d.created_at`);

    // Chỉ sự kiện của camera phòng (có room_id) đang trống khu vực.
    await q.query(`
      UPDATE iot_device_events e SET zone_id = cz.zone_id
        FROM tmp_camera_zone cz
       WHERE e.event_type = 'ivss_face_event' AND e.zone_id IS NULL AND e.room_id IS NOT NULL
         AND cz.channel = e.payload_json->>'channelId'`);

    // Hiện diện khu vực: cùng điều kiện với ZonePresenceWriterService (loại khu vực, giờ camera tin được).
    await q.query(`
      INSERT INTO zone_presence_events
             (zone_id, device_id, user_id, event_type, event_time, source_type, metadata_json)
      SELECT e.zone_id, e.device_id, u.id, 'appear', e.event_time, 'ivss',
             jsonb_build_object('channelId', e.payload_json->'channelId', 'szUid', e.payload_json->'szUid',
                                'similarity', e.payload_json->'similarity', 'sourceEventId', e.id, 'backfill', '${MARK}')
        FROM iot_device_events e
        JOIN zones z ON z.id = e.zone_id AND z.zone_type IN ('corridor', 'lobby', 'parking')
        LEFT JOIN users u ON u.id::text = e.payload_json->>'userId'
       WHERE e.event_type = 'ivss_face_event' AND e.room_id IS NOT NULL
         AND COALESCE(e.payload_json->>'utcFallback', 'false') <> 'true'
         AND NOT EXISTS (SELECT 1 FROM zone_presence_events p WHERE p.metadata_json->>'sourceEventId' = e.id::text)`);
  }

  public async down(q: QueryRunner): Promise<void> {
    // zone_id trên sự kiện giữ nguyên: bản cũ đọc được, và không phân biệt được với giá trị ghi sau này.
    await q.query(`DELETE FROM zone_presence_events WHERE metadata_json->>'backfill' = '${MARK}'`);
  }
}
