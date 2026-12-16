import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Tách gắn phòng tầng 1 Tòa A:
 * - T1-5: chỉ phục vụ Phòng họp A102 (bỏ A114 và xóa metadata_json.served_room_ids).
 * - CAM-A107-01 (10.43.31.40): chuyển sang phục vụ Phòng họp A114.
 * - CAM-A107-02 (10.43.31.41): giữ nguyên phục vụ Phòng họp A107.
 */
export class ReassignT15AndA114Camera20261216000002 implements MigrationInterface {
  name = 'ReassignT15AndA114Camera20261216000002';

  private async findRoomId(q: QueryRunner, patterns: string[]): Promise<string | null> {
    for (const p of patterns) {
      const rows = (await q.query(
        `SELECT id FROM rooms
          WHERE deleted_at IS NULL
            AND (lower(room_code) = lower($1) OR lower(room_name) LIKE lower($2))
          ORDER BY CASE WHEN lower(room_code) = lower($1) THEN 0 ELSE 1 END
          LIMIT 1`,
        [p, `%${p}%`],
      )) as Array<{ id: string }>;
      if (rows[0]?.id) return rows[0].id;
    }
    return null;
  }

  public async up(q: QueryRunner): Promise<void> {
    const roomA102 = await this.findRoomId(q, ['A102', 'A.102', '102']);
    const roomA107 = await this.findRoomId(q, ['A107', 'A.107', '107']);
    const roomA114 = await this.findRoomId(q, ['A114', 'A.114', '114']);

    // 1. T1-5 chỉ gán Phòng họp A102 (+ Hành lang), bỏ A114 & served_room_ids
    await q.query(
      `UPDATE iot_devices
          SET room_id = COALESCE($1::uuid, room_id),
              metadata_json = (COALESCE(metadata_json, '{}'::jsonb) - 'served_room_ids')
                              || jsonb_build_object('tags', $2::jsonb),
              updated_at = NOW()
        WHERE lower(device_code) = 't1-5'`,
      [roomA102, JSON.stringify(['Phòng họp A102', 'Hành lang'])],
    );

    // 2. CAM-A107-01 (10.43.31.40) gán cho Phòng họp A114
    await q.query(
      `UPDATE iot_devices
          SET device_name = 'Camera phòng họp A114',
              room_id = COALESCE($1::uuid, room_id),
              metadata_json = COALESCE(metadata_json, '{}'::jsonb)
                              || jsonb_build_object('tags', $2::jsonb),
              updated_at = NOW()
        WHERE lower(device_code) = 'cam-a107-01' OR ip_address = '10.43.31.40'`,
      [roomA114, JSON.stringify(['Phòng họp A114'])],
    );

    // 3. Đảm bảo mapping HGVision camera -> channelId -> roomId cho A114 & A107 để tự điểm danh cuộc họp
    const readCfg = async (key: string): Promise<Record<string, any>> => {
      const rows = (await q.query(
        `SELECT config_json FROM system_configs WHERE config_key = $1 AND is_active = true LIMIT 1`,
        [key],
      )) as Array<{ config_json: Record<string, any> | null }>;
      return rows[0]?.config_json && typeof rows[0].config_json === 'object'
        ? { ...rows[0].config_json }
        : {};
    };

    const camChMap = await readCfg('hgvision.camera_channel_map');
    const chRoomMap = await readCfg('ivss.channel_room_map');

    const usedChannels = new Set<number>(
      [
        ...Object.values(camChMap).map(Number),
        ...Object.keys(chRoomMap).map(Number),
      ].filter((n) => Number.isFinite(n) && n > 0),
    );
    let nextCh = usedChannels.size ? Math.max(...usedChannels) + 1 : 101;
    const allocChannel = (existingNames: string[]): number => {
      for (const n of existingNames) {
        const cur = Number(camChMap[n]);
        if (Number.isFinite(cur) && cur > 0) return cur;
      }
      while (usedChannels.has(nextCh)) nextCh++;
      usedChannels.add(nextCh);
      return nextCh++;
    };

    if (roomA114) {
      const names = ['Camera phòng họp A107 - 1', 'Camera phòng họp A114', 'CAM-A107-01'];
      const ch = allocChannel(names);
      for (const n of names) camChMap[n] = ch;
      chRoomMap[String(ch)] = roomA114;
    }
    if (roomA107) {
      const names = ['Camera phòng họp A107 - 2', 'CAM-A107-02'];
      const ch = allocChannel(names);
      for (const n of names) camChMap[n] = ch;
      chRoomMap[String(ch)] = roomA107;
    }

    const upsertCfg = async (key: string, json: Record<string, any>) => {
      const updated = (await q.query(
        `UPDATE system_configs SET config_json = $2::jsonb, is_active = true, updated_at = NOW()
          WHERE config_key = $1 RETURNING config_key`,
        [key, JSON.stringify(json)],
      )) as Array<{ config_key: string }>;
      if (!updated.length) {
        await q.query(
          `INSERT INTO system_configs (config_key, config_json, is_active)
           VALUES ($1, $2::jsonb, true)`,
          [key, JSON.stringify(json)],
        );
      }
    };

    await upsertCfg('hgvision.camera_channel_map', camChMap);
    await upsertCfg('ivss.channel_room_map', chRoomMap);
  }

  public async down(): Promise<void> {
    // Giữ nguyên cấu hình phòng họp thực tế khi revert.
  }
}
