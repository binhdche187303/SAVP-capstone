import { MigrationInterface, QueryRunner } from 'typeorm';

interface ZoneDef {
  code: string;
  name: string;
  type: 'corridor' | 'lobby' | 'gate';
  building: string | null;
  floor: string | null;
}

interface RealCameraDef {
  code: string;
  model: string;
  cabinet: string;
  drawingNo: string;
  serial: string | null;
  ip: string;
  zoneCode: string;
  roomCode?: string;
  tags?: string[];
  layout: { floor_key: string; x: number; y: number; angle: number };
}

const CAMERA_DEVICE_TYPES = [
  'ip_camera',
  'door_camera',
  'room_camera',
  'anpr_camera',
  'face_camera',
];

const ZONES: Record<string, ZoneDef> = {
  A1_G: {
    code: 'A1_G',
    name: 'Khối A1 – Tầng trệt',
    type: 'corridor',
    building: 'A1',
    floor: 'G',
  },
  A1_L1: {
    code: 'A1_L1',
    name: 'Khối A1 – Lầu 1',
    type: 'corridor',
    building: 'A1',
    floor: '1',
  },
  A1_L2: {
    code: 'A1_L2',
    name: 'Khối A1 – Lầu 2',
    type: 'corridor',
    building: 'A1',
    floor: '2',
  },
  A2_L1: {
    code: 'A2_L1',
    name: 'Hội trường – Lầu 1',
    type: 'lobby',
    building: 'A2',
    floor: '1',
  },
  B1_G: {
    code: 'B1_G',
    name: 'Khối B1 – Tầng trệt',
    type: 'corridor',
    building: 'B1',
    floor: 'G',
  },
  GATE_1: {
    code: 'GATE_1',
    name: 'Cổng 1',
    type: 'gate',
    building: null,
    floor: null,
  },
  GATE_2: {
    code: 'GATE_2',
    name: 'Cổng 2',
    type: 'gate',
    building: null,
    floor: null,
  },
  GATE_2A: {
    code: 'GATE_2A',
    name: 'Cổng 2A',
    type: 'gate',
    building: null,
    floor: null,
  },
  GATE_3: {
    code: 'GATE_3',
    name: 'Cổng 3',
    type: 'gate',
    building: null,
    floor: null,
  },
};

const GATE_FLOOR = 'Khuôn viên - Cổng';

export const REAL_CAMERAS: readonly RealCameraDef[] = [
  // Khối A1 - Tầng trệt (G-1 .. G-9)
  {
    code: 'G-1',
    model: 'DH-IPC-HDBW3449R-ZS-IL',
    cabinet: 'A1-101',
    drawingNo: '1 - Phải',
    serial: 'CJ06EDFPAG9FFD0',
    ip: '10.43.31.222',
    zoneCode: 'A1_G',
    layout: { floor_key: 'A1 - Tầng G', x: 177, y: 173, angle: 180 },
  },
  {
    code: 'G-2',
    model: 'DH-IPC-HDBW3449R-ZS-IL',
    cabinet: 'A1-101',
    drawingNo: '2 - Phải',
    serial: 'CJ06EDFPAG31812',
    ip: '10.43.31.223',
    zoneCode: 'A1_G',
    layout: { floor_key: 'A1 - Tầng G', x: 216, y: 159, angle: 270 },
  },
  {
    code: 'G-3',
    model: 'DH-IPC-HDBW3449R-ZS-IL',
    cabinet: 'A1-101',
    drawingNo: '3 - Phải',
    serial: 'CJ06EDFPAGFB33C',
    ip: '10.43.31.224',
    zoneCode: 'A1_G',
    layout: { floor_key: 'A1 - Tầng G', x: 214, y: 181, angle: 0 },
  },
  {
    code: 'G-4',
    model: 'DH-IPC-HDBW3449R-ZS-IL',
    cabinet: 'A1-101',
    drawingNo: '6 - Phải',
    serial: 'CJ06EDFPAG695DC',
    ip: '10.43.31.225',
    zoneCode: 'A1_G',
    layout: { floor_key: 'A1 - Tầng G', x: 504, y: 148, angle: 90 },
  },
  {
    code: 'G-5',
    model: 'DH-IPC-HDBW3449R-ZS-IL',
    cabinet: 'A1-101',
    drawingNo: '8 - Phải',
    serial: 'CJ06EDFPAG2A002',
    ip: '10.43.31.226',
    zoneCode: 'A1_G',
    layout: { floor_key: 'A1 - Tầng G', x: 431, y: 189, angle: 0 },
  },
  {
    code: 'G-6',
    model: 'DH-IPC-HDBW3449R-ZS-IL',
    cabinet: 'A1-102',
    drawingNo: '1 - Trái',
    serial: 'CJ06EDFPAGF5903',
    ip: '10.43.31.227',
    zoneCode: 'A1_G',
    layout: { floor_key: 'A1 - Tầng G', x: 576, y: 188, angle: 180 },
  },
  {
    code: 'G-7',
    model: 'DH-IPC-HDBW3449R-ZS-IL',
    cabinet: 'A1-102',
    drawingNo: '2 - Trái',
    serial: 'CJ06EDFPAG68B9E',
    ip: '10.43.31.228',
    zoneCode: 'A1_G',
    layout: { floor_key: 'A1 - Tầng G', x: 794, y: 178, angle: 180 },
  },
  {
    code: 'G-8',
    model: 'DH-IPC-HDBW3449R-ZS-IL',
    cabinet: 'A1-102',
    drawingNo: '3 - Trái',
    serial: 'CJ06EDFPAG91A48',
    ip: '10.43.31.229',
    zoneCode: 'A1_G',
    layout: { floor_key: 'A1 - Tầng G', x: 802, y: 159, angle: 270 },
  },
  {
    code: 'G-9',
    model: 'DH-IPC-HDBW3449R-ZS-IL',
    cabinet: 'A1-102',
    drawingNo: '6 - Trái',
    serial: 'CJ06EDFPAG6E0E3',
    ip: '10.43.31.230',
    zoneCode: 'A1_G',
    layout: { floor_key: 'A1 - Tầng G', x: 832, y: 174, angle: 0 },
  },

  // Khối A1 - Lầu 1 (T1-1 .. T1-6)
  {
    code: 'T1-1',
    model: 'DH-IPC-HDBW3449R-ZS-IL',
    cabinet: 'A1-101',
    drawingNo: '1 - Phải',
    serial: 'CJ06EDFPAG9CE85',
    ip: '10.43.31.231',
    zoneCode: 'A1_L1',
    layout: { floor_key: 'A1 - Tầng 1', x: 215, y: 160, angle: 180 },
  },
  {
    code: 'T1-2',
    model: 'DH-IPC-HDBW3449R-ZS-IL',
    cabinet: 'A1-101',
    drawingNo: '3 - Phải',
    serial: 'CJ06EDFPAG5DBF5',
    ip: '10.43.31.232',
    zoneCode: 'A1_L1',
    roomCode: 'A103',
    tags: ['Phòng họp 103'],
    layout: { floor_key: 'A1 - Tầng 1', x: 444, y: 174, angle: 180 },
  },
  {
    code: 'T1-3',
    model: 'DH-IPC-HDBW3449R-ZS-IL',
    cabinet: 'A1-101',
    drawingNo: '4 - Phải',
    serial: 'CJ06EDFPAG1B64A',
    ip: '10.43.31.233',
    zoneCode: 'A1_L1',
    layout: { floor_key: 'A1 - Tầng 1', x: 457, y: 179, angle: 0 },
  },
  {
    code: 'T1-4',
    model: 'DH-IPC-HDBW3449R-ZS-IL',
    cabinet: 'A1-102',
    drawingNo: '1 - Trái',
    serial: 'CJ06EDFPAG8CB02',
    ip: '10.43.31.234',
    zoneCode: 'A1_L1',
    layout: { floor_key: 'A1 - Tầng 1', x: 550, y: 179, angle: 180 },
  },
  {
    code: 'T1-5',
    model: 'DH-IPC-HDBW3449R-ZS-IL',
    cabinet: 'A1-102',
    drawingNo: '3 - Trái',
    serial: 'CJ06EDFPAGC8FA2',
    ip: '10.43.31.235',
    zoneCode: 'A1_L1',
    roomCode: 'A102',
    tags: ['Phòng 102'],
    layout: { floor_key: 'A1 - Tầng 1', x: 565, y: 174, angle: 0 },
  },
  {
    code: 'T1-6',
    model: 'DH-IPC-HDBW3449R-ZS-IL',
    cabinet: 'A1-102',
    drawingNo: '4 - Trái',
    serial: 'CJ06EDFPAGD7AD5',
    ip: '10.43.31.236',
    zoneCode: 'A1_L1',
    layout: { floor_key: 'A1 - Tầng 1', x: 794, y: 161, angle: 270 },
  },

  // Khối A1 - Lầu 2 (T2-1)
  {
    code: 'T2-1',
    model: 'DH-IPC-HDBW3449R-ZS-IL',
    cabinet: 'A1-101',
    drawingNo: '1 - Phải',
    serial: 'CJ06EDFPAGE151D',
    ip: '10.43.31.237',
    zoneCode: 'A1_L2',
    roomCode: 'A204BIS',
    tags: ['Phòng 204'],
    layout: { floor_key: 'A1 - Tầng 2', x: 215, y: 160, angle: 180 },
  },

  // Hội trường - Lầu 1 (HT-1 .. HT-2)
  {
    code: 'HT-1',
    model: 'DH-IPC-HDBW3449R-ZS-IL',
    cabinet: 'Tầng 2 hội trường',
    drawingNo: '3',
    serial: 'CJ06EDFPAG3F730',
    ip: '10.43.31.238',
    zoneCode: 'A2_L1',
    layout: { floor_key: 'A2 - Tầng 1', x: 593, y: 285, angle: 0 },
  },
  {
    code: 'HT-2',
    model: 'DH-IPC-HDBW3449R-ZS-IL',
    cabinet: 'Tầng 2 hội trường',
    drawingNo: '4',
    serial: 'CJ06EDFPAG3146A',
    ip: '10.43.31.239',
    zoneCode: 'A2_L1',
    layout: { floor_key: 'A2 - Tầng 1', x: 593, y: 368, angle: 0 },
  },

  // Khối B1 - Tầng trệt (B1-1 .. B1-2)
  {
    code: 'B1-1',
    model: 'DH-IPC-HDBW3449R-ZS-IL',
    cabinet: 'B1-PKT',
    drawingNo: '1',
    serial: 'CJ06EDFPAG5E54F',
    ip: '10.43.31.240',
    zoneCode: 'B1_G',
    layout: { floor_key: 'B1 - Tầng G', x: 220, y: 246, angle: 180 },
  },
  {
    code: 'B1-2',
    model: 'DH-IPC-HDBW3449R-ZS-IL',
    cabinet: 'B1-PKT',
    drawingNo: '4',
    serial: 'CJ06EDFPAG29616',
    ip: '10.43.31.241',
    zoneCode: 'B1_G',
    layout: { floor_key: 'B1 - Tầng G', x: 922, y: 248, angle: 180 },
  },

  // Cổng 1 (Gate1-1 .. Gate1-3)
  {
    code: 'Gate1-1',
    model: 'DH-IPC-HFW3449E-AS-IL',
    cabinet: 'Tủ KT Cổng 1',
    drawingNo: '1',
    serial: 'CJ04F51PAG3CD75',
    ip: '10.43.31.242',
    zoneCode: 'GATE_1',
    layout: { floor_key: GATE_FLOOR, x: 458, y: 559, angle: 225 },
  },
  {
    code: 'Gate1-2',
    model: 'DH-IPC-HFW3449E-AS-IL',
    cabinet: 'Tủ KT Cổng 1',
    drawingNo: '2',
    serial: 'CJ04F51PAG245C5',
    ip: '10.43.31.243',
    zoneCode: 'GATE_1',
    layout: { floor_key: GATE_FLOOR, x: 480, y: 559, angle: 315 },
  },
  {
    code: 'Gate1-3',
    model: 'DH-IPC-HFW3449E-AS-IL',
    cabinet: 'Tủ KT Cổng 1',
    drawingNo: '3',
    serial: null,
    ip: '10.43.31.244',
    zoneCode: 'GATE_1',
    layout: { floor_key: GATE_FLOOR, x: 469, y: 575, angle: 270 },
  },

  // Cổng 2 (Gate2-1 .. Gate2-4)
  {
    code: 'Gate2-1',
    model: 'DH-IPC-HFW3449E-AS-IL',
    cabinet: 'Tủ KT Cổng 2',
    drawingNo: '1',
    serial: 'CJ04F51PAG4E4FC',
    ip: '10.43.31.245',
    zoneCode: 'GATE_2',
    layout: { floor_key: GATE_FLOOR, x: 208, y: 526, angle: 225 },
  },
  {
    code: 'Gate2-2',
    model: 'DH-IPC-HFW3449E-AS-IL',
    cabinet: 'Tủ KT Cổng 2',
    drawingNo: '2',
    serial: 'CJ102ADPAGD3FB3',
    ip: '10.43.31.246',
    zoneCode: 'GATE_2',
    layout: { floor_key: GATE_FLOOR, x: 269, y: 526, angle: 315 },
  },
  {
    code: 'Gate2-3',
    model: 'DH-IPC-HFW3449E-AS-IL',
    cabinet: 'Tủ KT Cổng 2',
    drawingNo: '3',
    serial: 'CJ102ADPAG55A8F',
    ip: '10.43.31.247',
    zoneCode: 'GATE_2',
    layout: { floor_key: GATE_FLOOR, x: 208, y: 544, angle: 135 },
  },
  {
    code: 'Gate2-4',
    model: 'DH-IPC-HFW3449E-AS-IL',
    cabinet: 'Tủ KT Cổng 2',
    drawingNo: '4',
    serial: 'CJ04F51PAGB83E8',
    ip: '10.43.31.248',
    zoneCode: 'GATE_2',
    layout: { floor_key: GATE_FLOOR, x: 269, y: 544, angle: 45 },
  },

  // Cổng 2A (Gate2A-1 .. Gate2A-3)
  {
    code: 'Gate2A-1',
    model: 'DH-IPC-HFW3449E-AS-IL',
    cabinet: 'Tủ KT Cổng 2A',
    drawingNo: '1',
    serial: 'CJ04F51PAG48614',
    ip: '10.43.31.249',
    zoneCode: 'GATE_2A',
    layout: { floor_key: GATE_FLOOR, x: 258, y: 249, angle: 210 },
  },
  {
    code: 'Gate2A-2',
    model: 'DH-IPC-HFW3449E-AS-IL',
    cabinet: 'Tủ KT Cổng 2A',
    drawingNo: '2',
    serial: 'CJ102ADPAG90637',
    ip: '10.43.31.250',
    zoneCode: 'GATE_2A',
    layout: { floor_key: GATE_FLOOR, x: 286, y: 250, angle: 330 },
  },
  {
    code: 'Gate2A-3',
    model: 'DH-IPC-HFW3449E-AS-IL',
    cabinet: 'Tủ KT Cổng 2A',
    drawingNo: '3',
    serial: 'CJ04F51PAG9C7D7',
    ip: '10.43.31.251',
    zoneCode: 'GATE_2A',
    layout: { floor_key: GATE_FLOOR, x: 306, y: 258, angle: 45 },
  },

  // Cổng 3 (Gate3-1 .. Gate3-2)
  {
    code: 'Gate3-1',
    model: 'DH-IPC-HFW3449E-AS-IL',
    cabinet: 'Tủ KT Cổng 3',
    drawingNo: '1',
    serial: 'CJ04F51PAG53711',
    ip: '10.43.31.252',
    zoneCode: 'GATE_3',
    layout: { floor_key: GATE_FLOOR, x: 555, y: 181, angle: 270 },
  },
  {
    code: 'Gate3-2',
    model: 'DH-IPC-HFW3449E-AS-IL',
    cabinet: 'Tủ KT Cổng 3',
    drawingNo: '2',
    serial: 'CJ04F51PAG3ED6C',
    ip: '10.43.31.253',
    zoneCode: 'GATE_3',
    layout: { floor_key: GATE_FLOOR, x: 555, y: 208, angle: 90 },
  },
];

/**
 * Xóa toàn bộ camera mock / ngoài danh sách 32 camera thật của hệ thống,
 * đồng bộ 32 camera thật (G-1..Gate3-2) kèm khu vực và nhóm camera tương ứng.
 * Giữ nguyên thiết bị cầu nối/phi-camera (vd: HGVISION-FACE).
 */
export class ReplaceMockCamerasWithRealInventory20261211000003 implements MigrationInterface {
  name = 'ReplaceMockCamerasWithRealInventory20261211000003';

  async up(q: QueryRunner): Promise<void> {
    const allowedCodesLower = REAL_CAMERAS.map((c) => c.code.toLowerCase());

    // 1. Xóa mọi camera không thuộc danh sách 32 camera thật và mọi thiết bị IoT mock
    // (kể cả micro/cảm biến mock từ mock-local). Giữ nguyên cầu nối hệ thống nhưng ẩn khỏi UI thiết bị.
    await q.query(
      `DELETE FROM iot_devices
        WHERE (
          device_type = ANY($1::text[])
          AND lower(device_code) <> ALL($2::text[])
        )
        OR (
          device_type NOT IN ('hgvision_bridge', 'ivss_bridge')
          AND lower(device_code) <> ALL($2::text[])
          AND (
            device_code LIKE 'MK-%'
            OR device_code LIKE 'KTL-%'
            OR device_code LIKE 'DEMO-%'
            OR device_code LIKE 'CAMAI-MOCK-%'
            OR device_code LIKE 'MOCK-%'
            OR COALESCE(metadata_json->>'mock_local', 'false') = 'true'
            OR COALESCE(metadata_json->>'mock_ktl', 'false') = 'true'
            OR COALESCE(metadata_json->>'mock_camera', 'false') = 'true'
            OR COALESCE(metadata_json->>'mock_anpr_camera', 'false') = 'true'
            OR COALESCE(metadata_json->>'demo', 'false') = 'true'
          )
        )`,
      [CAMERA_DEVICE_TYPES, allowedCodesLower],
    );

    await q.query(
      `UPDATE iot_devices
          SET metadata_json = COALESCE(metadata_json, '{}'::jsonb) || '{"hidden": true}'::jsonb,
              updated_at = NOW()
        WHERE device_type IN ('hgvision_bridge', 'ivss_bridge')`,
    );

    // 2. Xóa các nhóm camera mock (KTL-G-*, MK-GRP-*) và xóa mềm các khu vực mock.
    await q.query(
      `DELETE FROM camera_groups
        WHERE group_code LIKE 'KTL-G-%'
           OR group_code LIKE 'MK-GRP-%'`,
    );

    await q.query(
      `UPDATE zones
          SET deleted_at = NOW(),
              status = 'inactive',
              updated_at = NOW()
        WHERE deleted_at IS NULL
          AND (
            COALESCE(metadata_json->>'mock_ktl', 'false') = 'true'
            OR COALESCE(metadata_json->>'mock_local', 'false') = 'true'
            OR zone_code LIKE 'KTL-%'
            OR zone_code LIKE 'MK-%'
            OR zone_code = 'TEST-GATE-01'
          )`,
    );

    // 3. Đảm bảo 9 khu vực và 9 nhóm camera tương ứng tồn tại.
    const zoneIds = new Map<string, string>();
    const groupIds = new Map<string, string>();

    for (const z of Object.values(ZONES)) {
      const existingZone = (await q.query(
        `SELECT id FROM zones WHERE zone_code = $1 AND deleted_at IS NULL LIMIT 1`,
        [z.code],
      )) as Array<{ id: string }>;

      let zoneId = existingZone[0]?.id;
      if (!zoneId) {
        const insZone = (await q.query(
          `INSERT INTO zones (zone_code, zone_name, zone_type, building, floor, description, status)
           VALUES ($1, $2, $3, $4, $5, 'Theo bản vẽ vị trí camera KTL Final', 'active')
           RETURNING id`,
          [z.code, z.name, z.type, z.building, z.floor],
        )) as Array<{ id: string }>;
        zoneId = insZone[0].id;
      }
      zoneIds.set(z.code, zoneId);

      const existingGroup = (await q.query(
        `SELECT id FROM camera_groups WHERE lower(group_code) = lower($1) LIMIT 1`,
        [z.code],
      )) as Array<{ id: string }>;

      let groupId = existingGroup[0]?.id;
      if (!groupId) {
        const insGroup = (await q.query(
          `INSERT INTO camera_groups (group_code, group_name, zone_id, purpose, description)
           VALUES ($1, $2, $3, 'Giám sát khu vực', 'Nhóm camera theo khu vực KTL Final')
           RETURNING id`,
          [z.code, z.name, zoneId],
        )) as Array<{ id: string }>;
        groupId = insGroup[0].id;
      }
      groupIds.set(z.code, groupId);
    }

    // 4. Đồng bộ 32 camera thật: cập nhật nếu đã tồn tại (giữ nguyên id, status, layout đã chỉnh),
    // hoặc thêm mới nếu chưa có. Kèm gán phòng và tag nếu được khai báo.
    for (const cam of REAL_CAMERAS) {
      const zone = ZONES[cam.zoneCode];
      const zoneId = zoneIds.get(cam.zoneCode)!;
      const groupId = groupIds.get(cam.zoneCode)!;
      const deviceType = zone.type === 'gate' ? 'door_camera' : 'ip_camera';

      let roomId: string | null = null;
      if (cam.roomCode) {
        const roomRows = (await q.query(
          `SELECT id FROM rooms WHERE deleted_at IS NULL AND lower(room_code) = lower($1) LIMIT 1`,
          [cam.roomCode],
        )) as Array<{ id: string }>;
        roomId = roomRows[0]?.id ?? null;
      }

      const baseMeta: Record<string, unknown> = {
        source: 'hgvision',
        camera_name: cam.code,
        model: cam.model,
        serial: cam.serial,
        cabinet: cam.cabinet,
        drawing_no: cam.drawingNo,
      };
      if (cam.tags?.length) {
        baseMeta.tags = cam.tags;
      }

      const existing = (await q.query(
        `SELECT id, metadata_json FROM iot_devices
          WHERE lower(device_code) = lower($1)
          LIMIT 1`,
        [cam.code],
      )) as Array<{
        id: string;
        metadata_json: Record<string, unknown> | null;
      }>;

      let deviceId: string;
      if (existing[0]) {
        deviceId = existing[0].id;
        const hasLayout = Boolean(existing[0].metadata_json?.layout);
        const mergedMeta = hasLayout
          ? baseMeta
          : { ...baseMeta, layout: cam.layout };

        await q.query(
          `UPDATE iot_devices
              SET device_code = $2,
                  ip_address = $3,
                  zone_id = $4,
                  room_id = COALESCE($5::uuid, room_id),
                  metadata_json = (COALESCE(metadata_json, '{}'::jsonb) - 'mock_ktl' - 'mock_local' - 'mock_camera' - 'mock_anpr_camera' - 'demo') || $6::jsonb,
                  updated_at = NOW()
            WHERE id = $1`,
          [
            deviceId,
            cam.code,
            cam.ip,
            zoneId,
            roomId,
            JSON.stringify(mergedMeta),
          ],
        );
      } else {
        const insDevice = (await q.query(
          `INSERT INTO iot_devices (
             device_code, device_name, device_type, zone_id, room_id, ip_address,
             status, health_status, metadata_json
           )
           VALUES ($1, $2, $3, $4, $5, $6, 'offline', 'unknown', $7::jsonb)
           RETURNING id`,
          [
            cam.code,
            `${cam.code} ${zone.name}`,
            deviceType,
            zoneId,
            roomId,
            cam.ip,
            JSON.stringify({ ...baseMeta, layout: cam.layout }),
          ],
        )) as Array<{ id: string }>;
        deviceId = insDevice[0].id;
      }

      await q.query(
        `DELETE FROM camera_group_members
          WHERE device_id = $1 AND group_id <> $2
            AND group_id IN (SELECT id FROM camera_groups WHERE zone_id IS NOT NULL)`,
        [deviceId, groupId],
      );
      await q.query(
        `INSERT INTO camera_group_members (group_id, device_id)
         VALUES ($1, $2)
         ON CONFLICT DO NOTHING`,
        [groupId, deviceId],
      );
    }
  }

  async down(): Promise<void> {
    // Không tự khôi phục camera mock hoặc xóa camera thật đã đồng bộ.
  }
}
