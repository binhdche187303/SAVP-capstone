import type { EntityManager } from 'typeorm';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * roomId → channelId (chuỗi) của nhóm camera gắn phòng đó: kênh trong `ivss.channel_room_map`
 * (camera trong phòng + camera hành lang gán cho phòng) và kênh của phòng chính có camera
 * kiêm phòng phụ (`iot_devices.metadata_json.served_room_ids`).
 */
export async function loadRoomChannels(
  m: Pick<EntityManager, 'query'>,
): Promise<Map<string, string[]>> {
  const rows: Array<{ config_json: unknown }> = await m.query(
    `SELECT config_json FROM system_configs
      WHERE config_key = 'ivss.channel_room_map' AND is_active = true LIMIT 1`,
  );
  const map = new Map<string, Set<string>>();
  const add = (roomId: string, ch: string) => {
    if (!map.has(roomId)) map.set(roomId, new Set());
    map.get(roomId)!.add(ch);
  };
  const raw = rows[0]?.config_json;
  if (raw && typeof raw === 'object') {
    for (const [ch, roomId] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof roomId === 'string' && UUID_RE.test(roomId)) add(roomId, ch);
    }
  }

  const served: Array<{ room_id: string; served_room_ids: unknown }> =
    await m.query(
      `SELECT room_id::text AS room_id, metadata_json->'served_room_ids' AS served_room_ids
       FROM iot_devices
      WHERE room_id IS NOT NULL
        AND jsonb_typeof(metadata_json->'served_room_ids') = 'array'`,
    );
  for (const d of served) {
    const chs = map.get(d.room_id);
    if (!chs || !Array.isArray(d.served_room_ids)) continue;
    for (const extra of d.served_room_ids) {
      if (typeof extra === 'string' && UUID_RE.test(extra)) {
        for (const ch of [...chs]) add(extra, ch);
      }
    }
  }

  return new Map([...map].map(([k, v]) => [k, [...v]]));
}

/** Kênh camera của 1 phòng (rỗng nếu phòng chưa gắn camera). */
export async function loadChannelsOfRoom(
  m: Pick<EntityManager, 'query'>,
  roomId: string | null | undefined,
): Promise<string[]> {
  if (!roomId) return [];
  return (await loadRoomChannels(m)).get(roomId) ?? [];
}
