import { MigrationInterface, QueryRunner } from 'typeorm';

interface A107CameraSpec {
  code: string;
  name: string;
  ip: string;
  streamUrl: string;
}

const A107_CAMERAS: readonly A107CameraSpec[] = [
  {
    code: 'CAM-A107-01',
    name: 'Camera phòng họp A107 - 1',
    ip: '10.43.31.40',
    streamUrl: 'rtsp://admin:UEL%40camera@10.43.31.40:554/profile2/media.smp',
  },
  {
    code: 'CAM-A107-02',
    name: 'Camera phòng họp A107 - 2',
    ip: '10.43.31.41',
    streamUrl: 'rtsp://admin:UEL%40camera@10.43.31.41:554/profile2/media.smp',
  },
];

/**
 * Thêm 2 camera Samsung (10.43.31.40, 10.43.31.41) gán nhãn Phòng họp A107,
 * gắn zone Tòa A – Tầng 1 (A1_L1), gắn phòng A107 và thêm vào nhóm GRP_TOA_A_HALL_MEETING.
 */
export class AddRoomA107SamsungCameras20261216000001 implements MigrationInterface {
  name = 'AddRoomA107SamsungCameras20261216000001';

  public async up(q: QueryRunner): Promise<void> {
    const zoneRows = (await q.query(
      `SELECT id FROM zones WHERE lower(zone_code) = 'a1_l1' AND deleted_at IS NULL LIMIT 1`,
    )) as Array<{ id: string }>;
    const zoneId = zoneRows[0]?.id ?? null;

    const roomRows = (await q.query(
      `SELECT id FROM rooms
        WHERE deleted_at IS NULL
          AND (lower(room_code) = 'a107' OR lower(room_name) LIKE '%107%')
        ORDER BY CASE WHEN lower(room_code) = 'a107' THEN 0 ELSE 1 END
        LIMIT 1`,
    )) as Array<{ id: string }>;
    const roomId = roomRows[0]?.id ?? null;

    const groupRows = (await q.query(
      `SELECT id FROM camera_groups WHERE lower(group_code) = 'grp_toa_a_hall_meeting' LIMIT 1`,
    )) as Array<{ id: string }>;
    const groupId = groupRows[0]?.id ?? null;

    for (const cam of A107_CAMERAS) {
      const meta = {
        brand: 'Samsung',
        tags: ['Phòng họp A107'],
        using_ai: true,
        rtsp_config: {
          rtsp_enabled: true,
          rtsp_port: 554,
          username: 'admin',
          password: 'UEL@camera',
          stream_path: '/profile2/media.smp',
        },
      };

      const existing = (await q.query(
        `SELECT id FROM iot_devices
          WHERE lower(device_code) = lower($1) OR ip_address = $2
          ORDER BY CASE WHEN lower(device_code) = lower($1) THEN 0 ELSE 1 END
          LIMIT 1`,
        [cam.code, cam.ip],
      )) as Array<{ id: string }>;

      let deviceId: string;
      if (existing[0]?.id) {
        deviceId = existing[0].id;
        await q.query(
          `UPDATE iot_devices
              SET device_code = $2,
                  device_name = $3,
                  device_type = 'ip_camera',
                  zone_id = COALESCE($4::uuid, zone_id),
                  room_id = COALESCE($5::uuid, room_id),
                  ip_address = $6,
                  stream_url = COALESCE(NULLIF(stream_url, ''), $7),
                  metadata_json = COALESCE(metadata_json, '{}'::jsonb) || $8::jsonb,
                  updated_at = NOW()
            WHERE id = $1`,
          [deviceId, cam.code, cam.name, zoneId, roomId, cam.ip, cam.streamUrl, JSON.stringify(meta)],
        );
      } else {
        const inserted = (await q.query(
          `INSERT INTO iot_devices (
             device_code, device_name, device_type, zone_id, room_id,
             ip_address, stream_url, status, health_status, metadata_json
           )
           VALUES ($1, $2, 'ip_camera', $3, $4, $5, $6, 'offline', 'unknown', $7::jsonb)
           RETURNING id`,
          [cam.code, cam.name, zoneId, roomId, cam.ip, cam.streamUrl, JSON.stringify(meta)],
        )) as Array<{ id: string }>;
        deviceId = inserted[0].id;
      }

      if (groupId) {
        await q.query(
          `INSERT INTO camera_group_members (group_id, device_id)
           VALUES ($1, $2)
           ON CONFLICT (group_id, device_id) DO NOTHING`,
          [groupId, deviceId],
        );
      }
    }
  }

  public async down(): Promise<void> {
    // Giữ nguyên camera thật khi revert migration.
  }
}
