import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Tòa A – Tầng 1: 8 camera chia 2 cụm "bọc 2 đầu" các phòng (sơ đồ của trường, 21/12/2026).
 *  - Cụm TRÁI (tủ A1-102 + cam phòng A114): T1-4, T1-5, T1-6, CAM-A107-01 → điểm danh A102 + A114.
 *  - Cụm PHẢI (tủ A1-101 + cam an ninh A107): T1-1, T1-2, T1-3, T1-7-AN → điểm danh A103 + A107.
 * Mỗi camera: phòng chính (room_id + ivss.channel_room_map) và phòng còn lại của cụm ở
 * metadata_json.served_room_ids ⇒ ai được nhận diện thì điểm danh vào cuộc họp mình là thành viên
 * (ivss-presence-ingestion resolveServedRoomMeeting), không dồn hết vào một phòng.
 * Kênh đã thành kênh phòng thì gỡ khỏi ivss.channel_presence_zone_map (1 kênh chỉ 1 vai — xem
 * channel-map-config.constant). Cấu hình cũ lưu ở system_configs 'backup.floor1_camera_clusters' cho down().
 */
const CLUSTERS: Array<{ rooms: [string[], string[]]; cams: Array<{ code: string; primary: 0 | 1 }> }> = [
  {
    rooms: [['A102', 'A.102', '102'], ['A114', 'A.114', '114']],
    cams: [
      { code: 'T1-4', primary: 1 },
      { code: 'T1-5', primary: 0 },
      { code: 'T1-6', primary: 0 },
      { code: 'CAM-A107-01', primary: 1 },
    ],
  },
  {
    rooms: [['A103', 'A.103', '103'], ['A107', 'A.107', '107']],
    cams: [
      { code: 'T1-1', primary: 1 },
      { code: 'T1-2', primary: 0 },
      { code: 'T1-3', primary: 0 },
      { code: 'T1-7-AN', primary: 1 },
    ],
  },
];
const BACKUP_KEY = 'backup.floor1_camera_clusters';

type Json = Record<string, unknown>;

export class FloorOneCameraClusters20261221000005 implements MigrationInterface {
  name = 'FloorOneCameraClusters20261221000005';

  private async roomId(q: QueryRunner, patterns: string[]): Promise<string | null> {
    for (const p of patterns) {
      const rows = (await q.query(
        `SELECT id FROM rooms
          WHERE deleted_at IS NULL AND (lower(room_code) = lower($1) OR lower(room_name) LIKE lower($2))
          ORDER BY CASE WHEN lower(room_code) = lower($1) THEN 0 ELSE 1 END LIMIT 1`,
        [p, `%${p}%`],
      )) as Array<{ id: string }>;
      if (rows[0]?.id) return rows[0].id;
    }
    return null;
  }

  private async readCfg(q: QueryRunner, key: string): Promise<Json> {
    const rows = (await q.query(
      `SELECT config_json FROM system_configs WHERE config_key = $1 AND is_active = true
        ORDER BY updated_at DESC NULLS LAST LIMIT 1`,
      [key],
    )) as Array<{ config_json: Json | null }>;
    const j = rows[0]?.config_json;
    return j && typeof j === 'object' && !Array.isArray(j) ? { ...j } : {};
  }

  private async upsertCfg(q: QueryRunner, key: string, json: unknown): Promise<void> {
    const updated = (await q.query(
      `UPDATE system_configs SET config_json = $2::jsonb, is_active = true, updated_at = NOW()
        WHERE config_key = $1 RETURNING config_key`,
      [key, JSON.stringify(json)],
    )) as unknown[];
    if (!updated.length) {
      await q.query(
        `INSERT INTO system_configs (config_key, config_json, is_active) VALUES ($1, $2::jsonb, true)`,
        [key, JSON.stringify(json)],
      );
    }
  }

  public async up(q: QueryRunner): Promise<void> {
    const camCh = await this.readCfg(q, 'hgvision.camera_channel_map');
    const chRoom = await this.readCfg(q, 'ivss.channel_room_map');
    const chZone = await this.readCfg(q, 'ivss.channel_presence_zone_map');
    const chByName = new Map(
      Object.entries(camCh).map(([k, v]) => [k.trim().replace(/\s+/g, ' ').toLowerCase(), String(v)]),
    );

    const codes = CLUSTERS.flatMap((c) => c.cams.map((x) => x.code.toLowerCase()));
    const devices = (await q.query(
      `SELECT id, lower(device_code) AS code, room_id, metadata_json,
              lower(trim(regexp_replace(COALESCE(NULLIF(metadata_json->>'camera_name',''), device_code), '\\s+', ' ', 'g'))) AS cam_key
         FROM iot_devices WHERE lower(device_code) = ANY($1)`,
      [codes],
    )) as Array<{ id: string; code: string; room_id: string | null; metadata_json: Json | null; cam_key: string }>;

    // Lưu cấu hình cũ để down() trả lại.
    await this.upsertCfg(q, BACKUP_KEY, {
      channel_room_map: chRoom,
      channel_presence_zone_map: chZone,
      devices: devices.map((d) => ({
        id: d.id,
        room_id: d.room_id,
        served_room_ids: d.metadata_json?.['served_room_ids'] ?? null,
      })),
    });

    for (const cluster of CLUSTERS) {
      const roomIds = [await this.roomId(q, cluster.rooms[0]), await this.roomId(q, cluster.rooms[1])];
      if (!roomIds[0] || !roomIds[1]) continue; // thiếu phòng ⇒ bỏ cả cụm, không gán nửa vời
      for (const cam of cluster.cams) {
        const d = devices.find((x) => x.code === cam.code.toLowerCase());
        if (!d) continue;
        const primary = roomIds[cam.primary]!;
        const other = roomIds[1 - cam.primary]!;
        await q.query(
          `UPDATE iot_devices
              SET room_id = $2::uuid,
                  metadata_json = COALESCE(metadata_json, '{}'::jsonb) || jsonb_build_object('served_room_ids', $3::jsonb),
                  updated_at = NOW()
            WHERE id = $1`,
          [d.id, primary, JSON.stringify([other])],
        );
        const ch = chByName.get(d.cam_key) ?? chByName.get(cam.code.toLowerCase());
        if (ch) {
          chRoom[ch] = primary;
          delete chZone[ch];
        }
      }
    }

    await this.upsertCfg(q, 'ivss.channel_room_map', chRoom);
    await this.upsertCfg(q, 'ivss.channel_presence_zone_map', chZone);
  }

  public async down(q: QueryRunner): Promise<void> {
    const backup = await this.readCfg(q, BACKUP_KEY);
    if (!backup['channel_room_map']) return;
    await this.upsertCfg(q, 'ivss.channel_room_map', backup['channel_room_map']);
    await this.upsertCfg(q, 'ivss.channel_presence_zone_map', backup['channel_presence_zone_map'] ?? {});
    const devices = (backup['devices'] ?? []) as Array<{ id: string; room_id: string | null; served_room_ids: unknown }>;
    for (const d of devices) {
      await q.query(
        `UPDATE iot_devices
            SET room_id = $2::uuid,
                metadata_json = CASE WHEN $3::jsonb IS NULL THEN COALESCE(metadata_json, '{}'::jsonb) - 'served_room_ids'
                                     ELSE COALESCE(metadata_json, '{}'::jsonb) || jsonb_build_object('served_room_ids', $3::jsonb) END,
                updated_at = NOW()
          WHERE id = $1`,
        [d.id, d.room_id, d.served_room_ids == null ? null : JSON.stringify(d.served_room_ids)],
      );
    }
  }
}
