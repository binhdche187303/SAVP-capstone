import type { EntityManager } from 'typeorm';

/** config_json dạng object → các cặp khóa/giá trị; dạng khác coi như rỗng. */
const pairs = `jsonb_each_text(CASE WHEN jsonb_typeof(sc.config_json) = 'object' THEN sc.config_json ELSE '{}'::jsonb END)`;

/**
 * Khu vực của từng kênh camera, mỗi kênh một dòng (channel text, zone_id uuid):
 *  1. `ivss.channel_presence_zone_map` — camera khu vực;
 *  2. `ivss.channel_zone_map` — camera cổng (đặt vai "Camera cổng ra vào" thì kênh chỉ nằm ở đây);
 *  3. khu vực khai trên chính camera (`iot_devices.zone_id`), nối qua `hgvision.camera_channel_map`.
 *
 * Camera phòng nằm ở `ivss.channel_room_map` nên không được có trong map 1 (một kênh một vai). Chỉ
 * đọc map 1 thì mọi lượt của camera phòng mất khu vực, dù camera vẫn được khai thuộc khu vực đó.
 */
export const CHANNEL_ZONE_SQL = `SELECT DISTINCT ON (c.channel) c.channel, z.id AS zone_id
           FROM (
             SELECT m.channel, m.zone_id, 0 AS rank, NULL::timestamptz AS created_at
               FROM system_configs sc CROSS JOIN LATERAL ${pairs} m(channel, zone_id)
              WHERE sc.config_key = 'ivss.channel_presence_zone_map' AND sc.is_active = true
              UNION ALL
             SELECT m.channel, m.zone_id, 1, NULL::timestamptz
               FROM system_configs sc CROSS JOIN LATERAL ${pairs} m(channel, zone_id)
              WHERE sc.config_key = 'ivss.channel_zone_map' AND sc.is_active = true
              UNION ALL
             SELECT m.channel, d.zone_id::text,
                    CASE WHEN lower(trim(d.metadata_json->>'camera_name')) = lower(trim(m.camera_name)) THEN 2 ELSE 3 END,
                    d.created_at
               FROM system_configs sc CROSS JOIN LATERAL ${pairs} m(camera_name, channel)
               JOIN iot_devices d
                 ON lower(trim(m.camera_name)) IN (lower(trim(d.metadata_json->>'camera_name')),
                                                   lower(trim(d.device_code)), lower(trim(d.device_name)))
              WHERE sc.config_key = 'hgvision.camera_channel_map' AND sc.is_active = true
                AND d.zone_id IS NOT NULL AND d.device_type NOT IN ('ivss_bridge', 'hgvision_bridge')
           ) c
           JOIN zones z ON z.id::text = lower(c.zone_id) AND z.deleted_at IS NULL
          ORDER BY c.channel, c.rank, c.created_at`;

/** Khu vực của một kênh camera; không tra được thì null. */
export async function zoneOfChannel(
  m: Pick<EntityManager, 'query'>,
  channelId: number | string,
): Promise<string | null> {
  const rows: Array<{ zone_id: string }> | undefined = await m.query(
    `SELECT cz.zone_id FROM (${CHANNEL_ZONE_SQL}) cz WHERE cz.channel = $1`,
    [String(channelId)],
  );
  return rows?.[0]?.zone_id ?? null;
}
