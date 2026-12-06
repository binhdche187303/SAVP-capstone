import { MigrationInterface, QueryRunner } from 'typeorm';

type Json = Record<string, unknown>;
const CAMERA_MAP = 'hgvision.camera_channel_map';
const PRESENCE_MAP = 'ivss.channel_presence_zone_map';
const GATE_MAP = 'ivss.channel_zone_map';
const DIRECTION_MAP = 'ivss.channel_direction_map';
const BACKUP = 'camera_mapping_backup_20261206';

const nameKey = (value: string): string =>
  value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();

/** Cột LUỒNG trong danh sách 32 camera; không dùng STT làm channel thật. */
const INVENTORY: Array<{
  name: string;
  zone: string;
  direction: string;
  gate: boolean;
}> = [
  ...Array.from({ length: 9 }, (_, i) => ({
    name: `G-${i + 1}`,
    zone: 'A1_G',
    direction: 'enter',
    gate: false,
  })),
  ...Array.from({ length: 6 }, (_, i) => ({
    name: `T1-${i + 1}`,
    zone: 'A1_L1',
    direction: [2, 5].includes(i + 1) ? 'leave' : 'enter',
    gate: false,
  })),
  { name: 'T2-1', zone: 'A1_L2', direction: 'enter', gate: false },
  ...[1, 2].map((i) => ({
    name: `HT-${i}`,
    zone: 'A2_L1',
    direction: 'enter',
    gate: false,
  })),
  ...[1, 2].map((i) => ({
    name: `B1-${i}`,
    zone: 'B1_G',
    direction: 'enter',
    gate: false,
  })),
  ...[1, 2, 3].map((i) => ({
    name: `Gate1-${i}`,
    zone: 'GATE_1',
    direction: i === 3 ? 'leave' : 'enter',
    gate: true,
  })),
  ...[1, 2, 3, 4].map((i) => ({
    name: `Gate2-${i}`,
    zone: 'GATE_2',
    direction: i >= 3 ? 'leave' : 'enter',
    gate: true,
  })),
  ...[1, 2, 3].map((i) => ({
    name: `Gate2A-${i}`,
    zone: 'GATE_2A',
    direction: i === 1 ? 'leave' : 'enter',
    gate: true,
  })),
  ...[1, 2].map((i) => ({
    name: `Gate3-${i}`,
    zone: 'GATE_3',
    direction: i === 1 ? 'leave' : 'enter',
    gate: true,
  })),
  { name: 'Camera phong IT', zone: 'A1_L1', direction: 'seen', gate: false },
  { name: 'Camera sanh bao ve', zone: 'A1_L1', direction: 'seen', gate: false },
];

/** Chỉ ánh xạ thiết bị đã tồn tại. Không tạo camera, không bật camera bị vô hiệu. */
export class MapCampusHgvisionCameras20261206000001 implements MigrationInterface {
  name = 'MapCampusHgvisionCameras20261206000001';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE ${BACKUP} (
      kind text NOT NULL, resource_key text NOT NULL,
      before_json jsonb, after_json jsonb, PRIMARY KEY(kind, resource_key)
    )`);
    // Ngăn ghi cấu hình xen kẽ trong lúc cấp mã kênh mới.
    await q.query('LOCK TABLE system_configs IN SHARE ROW EXCLUSIVE MODE');
    const configs: Array<{
      config_key: string;
      config_json: Json | null;
      is_active: boolean;
      value_type: string;
    }> = (await q.query(
      `SELECT config_key, config_json, is_active, value_type FROM system_configs
        WHERE config_key = ANY($1::text[]) FOR UPDATE`,
      [
        [
          CAMERA_MAP,
          PRESENCE_MAP,
          GATE_MAP,
          DIRECTION_MAP,
          'ivss.channel_room_map',
        ],
      ],
    )) as typeof configs;
    const maps: Record<string, Json> = {};
    for (const key of [CAMERA_MAP, PRESENCE_MAP, GATE_MAP, DIRECTION_MAP]) {
      if (configs.filter((c) => c.config_key === key).length > 1)
        throw new Error(`Có nhiều dòng cấu hình ${key}; cần kiểm tra lại.`);
      const row = configs.find((c) => c.config_key === key);
      if (
        row?.config_json &&
        (Array.isArray(row.config_json) || typeof row.config_json !== 'object')
      ) {
        throw new Error(
          `Cấu hình ${key} không phải bản đồ; dừng để giữ nguyên dữ liệu.`,
        );
      }
      if (row && !row.is_active)
        throw new Error(
          `Cấu hình ${key} đang tắt; cần kiểm tra trước khi ánh xạ.`,
        );
      maps[key] = { ...(row?.config_json ?? {}) };
    }
    const devices: Array<{
      id: string;
      device_code: string;
      device_name: string;
      zone_id: string | null;
      metadata_json: Json | null;
    }> =
      (await q.query(`SELECT id, device_code, device_name, zone_id, metadata_json FROM iot_devices
        WHERE device_type IN ('ip_camera', 'door_camera', 'anpr_camera', 'face_camera', 'room_camera') FOR UPDATE`)) as typeof devices;
    const zones: Array<{ id: string; zone_code: string }> = (await q.query(
      'SELECT id, zone_code FROM zones WHERE deleted_at IS NULL',
    )) as typeof zones;
    const reserved = new Set<number>();
    for (const value of Object.values(maps[CAMERA_MAP])) {
      const n = Number(value);
      if (!Number.isSafeInteger(n) || n < 1)
        throw new Error('Có mã kênh camera không hợp lệ.');
      reserved.add(n);
    }
    // Kênh có trong các map IVSS khác cũng được giữ chỗ, kể cả thiếu tên HGVision.
    for (const c of configs.filter((c) => c.config_key !== CAMERA_MAP)) {
      for (const key of Object.keys(c.config_json ?? {})) {
        if (/^\d+$/.test(key)) reserved.add(Number(key));
      }
    }
    let nextChannel = 8;
    let changed = 0;
    const assigned = new Set<number>();
    for (const camera of INVENTORY) {
      const key = nameKey(camera.name);
      const found = devices.filter((d) =>
        [d.metadata_json?.camera_name, d.device_code, d.device_name].some(
          (n) => typeof n === 'string' && nameKey(n) === key,
        ),
      );
      if (found.length > 1)
        throw new Error(
          `Có nhiều thiết bị cùng tên ${camera.name}; cần kiểm tra lại.`,
        );
      if (!found.length) continue; // DB local/test không có camera thật.
      const device = found[0];
      const zone = zones.filter((z) => z.zone_code === camera.zone);
      if (zone.length !== 1)
        throw new Error(
          `Không tìm thấy duy nhất khu vực ${camera.zone} cho ${camera.name}.`,
        );
      const aliases = Object.entries(maps[CAMERA_MAP]).filter(
        ([n]) => nameKey(n) === key,
      );
      const channels = [...new Set(aliases.map(([, v]) => Number(v)))];
      if (channels.length > 1)
        throw new Error(`Tên ${camera.name} đang trỏ tới nhiều kênh.`);
      let channel = channels[0];
      if (channel === undefined) {
        while (reserved.has(nextChannel)) nextChannel++;
        channel = nextChannel++;
        reserved.add(channel);
      }
      if (
        assigned.has(channel) ||
        Object.entries(maps[CAMERA_MAP]).some(
          ([n, v]) => Number(v) === channel && nameKey(n) !== key,
        )
      ) {
        throw new Error(
          `Kênh ${channel} đang dùng chung cho nhiều camera; dừng để tránh gán nhầm.`,
        );
      }
      const roomMap = configs.find(
        (c) => c.config_key === 'ivss.channel_room_map',
      );
      if (roomMap?.is_active && roomMap.config_json?.[String(channel)]) {
        throw new Error(
          `Kênh ${channel} đã gán phòng họp; cần bỏ gán phòng trước khi chuyển khu vực.`,
        );
      }
      assigned.add(channel);
      maps[CAMERA_MAP][camera.name] = channel;
      maps[PRESENCE_MAP][String(channel)] = zone[0].id;
      maps[DIRECTION_MAP][String(channel)] = camera.direction;
      if (camera.gate) maps[GATE_MAP][String(channel)] = zone[0].id;
      else delete maps[GATE_MAP][String(channel)];
      await this.backup(
        q,
        'device',
        device.id,
        { zone_id: device.zone_id },
        { zone_id: zone[0].id },
      );
      await q.query(
        'UPDATE iot_devices SET zone_id = $2, updated_at = now() WHERE id = $1',
        [device.id, zone[0].id],
      );
      // Hai camera tạm chuyển khu vực phải xuất hiện trong nhóm A1 tầng 1.
      if (['Camera phong IT', 'Camera sanh bao ve'].includes(camera.name)) {
        const groups: Array<{ id: string }> = (await q.query(
          'SELECT id FROM camera_groups WHERE zone_id = $1 ORDER BY group_code LIMIT 1',
          [zone[0].id],
        )) as typeof groups;
        if (groups[0]) {
          const old: Array<{ group_id: string }> = (await q.query(
            `SELECT m.group_id FROM camera_group_members m
            JOIN camera_groups g ON g.id = m.group_id WHERE m.device_id = $1 AND g.zone_id IS NOT NULL ORDER BY m.group_id`,
            [device.id],
          )) as typeof old;
          await this.backup(
            q,
            'membership',
            device.id,
            { ids: old.map((g) => g.group_id) },
            { ids: [groups[0].id] },
          );
          await q.query(
            `DELETE FROM camera_group_members WHERE device_id = $1
            AND group_id IN (SELECT id FROM camera_groups WHERE zone_id IS NOT NULL)`,
            [device.id],
          );
          await q.query(
            `INSERT INTO camera_group_members (group_id, device_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
            [groups[0].id, device.id],
          );
        }
      }
      changed++;
    }
    if (!changed) return;
    for (const key of [CAMERA_MAP, PRESENCE_MAP, GATE_MAP, DIRECTION_MAP]) {
      const before = configs.find((c) => c.config_key === key);
      await this.backup(
        q,
        'config',
        key,
        before
          ? {
              config_json: before.config_json,
              is_active: before.is_active,
              value_type: before.value_type,
            }
          : null,
        { config_json: maps[key], is_active: true, value_type: 'json' },
      );
      if (before)
        await q.query(
          `UPDATE system_configs SET config_json = $2::jsonb,
        value_type = 'json', version_no = version_no + 1, updated_at = now() WHERE config_key = $1`,
          [key, JSON.stringify(maps[key])],
        );
      else
        await q.query(
          `INSERT INTO system_configs (config_key, config_json, value_type, config_group, is_active)
        VALUES ($1, $2::jsonb, 'json', $3, true)`,
          [
            key,
            JSON.stringify(maps[key]),
            key.startsWith('hgvision.') ? 'hgvision' : 'ivss',
          ],
        );
    }
  }

  private async backup(
    q: QueryRunner,
    kind: string,
    key: string,
    before: Json | null,
    after: Json,
  ): Promise<void> {
    await q.query(
      `INSERT INTO ${BACKUP} VALUES ($1, $2, $3::jsonb, $4::jsonb)`,
      [kind, key, JSON.stringify(before), JSON.stringify(after)],
    );
  }

  async down(q: QueryRunner): Promise<void> {
    // Không ghi đè cấu hình được người vận hành sửa sau migration.
    const rows: Array<{
      kind: string;
      resource_key: string;
      before_json: Json | null;
      after_json: Json;
    }> = (await q.query(
      `SELECT * FROM ${BACKUP} ORDER BY kind, resource_key`,
    )) as typeof rows;
    for (const row of rows) {
      const {
        kind,
        resource_key: key,
        before_json: before,
        after_json: after,
      } = row;
      if (kind === 'config') {
        const current: Array<{ matches: boolean }> = (await q.query(
          `SELECT
          jsonb_build_object('config_json', config_json, 'is_active', is_active, 'value_type', value_type) = $2::jsonb AS matches
          FROM system_configs WHERE config_key = $1 FOR UPDATE`,
          [key, JSON.stringify(after)],
        )) as typeof current;
        if (!current[0]?.matches)
          throw new Error(
            `Cấu hình ${key} đã thay đổi sau migration; không tự ghi đè.`,
          );
        if (before)
          await q.query(
            `UPDATE system_configs SET config_json = $2::jsonb, is_active = $3,
          value_type = $4, version_no = version_no + 1, updated_at = now() WHERE config_key = $1`,
            [
              key,
              JSON.stringify(before.config_json),
              before.is_active,
              before.value_type,
            ],
          );
        else
          await q.query('DELETE FROM system_configs WHERE config_key = $1', [
            key,
          ]);
      } else if (kind === 'device') {
        const current: Array<{ zone_id: string | null }> = (await q.query(
          'SELECT zone_id FROM iot_devices WHERE id = $1 FOR UPDATE',
          [key],
        )) as typeof current;
        if (current[0]?.zone_id !== after.zone_id)
          throw new Error(`Camera ${key} đã chuyển khu vực sau migration.`);
        await q.query(
          'UPDATE iot_devices SET zone_id = $2, updated_at = now() WHERE id = $1',
          [key, before?.zone_id],
        );
      } else if (kind === 'membership') {
        const current: Array<{ group_id: string }> = (await q.query(
          `SELECT m.group_id FROM camera_group_members m
          JOIN camera_groups g ON g.id = m.group_id WHERE m.device_id = $1 AND g.zone_id IS NOT NULL ORDER BY m.group_id`,
          [key],
        )) as typeof current;
        if (
          JSON.stringify(current.map((g) => g.group_id)) !==
          JSON.stringify(after.ids)
        )
          throw new Error(`Nhóm camera ${key} đã được sửa sau migration.`);
        await q.query(
          `DELETE FROM camera_group_members WHERE device_id = $1
          AND group_id IN (SELECT id FROM camera_groups WHERE zone_id IS NOT NULL)`,
          [key],
        );
        for (const id of (before?.ids ?? []) as string[])
          await q.query(
            'INSERT INTO camera_group_members (group_id, device_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
            [id, key],
          );
      }
    }
    await q.query(`DROP TABLE ${BACKUP}`);
  }
}
