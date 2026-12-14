import { MigrationInterface, QueryRunner } from 'typeorm';

interface ZoneSpec {
  code: string;
  name: string;
  building: string;
  floor: string | null;
  type: string;
  description: string;
}

interface CameraSpec {
  code: string;
  name: string;
  ip: string;
  zoneCode: string;
  deviceType?: string;
  model?: string;
  brand?: string;
  cabinet?: string;
  drawingNo?: string;
  serial?: string;
  tags: string[];
  primaryRoomPatterns?: string[];
  extraRoomPatterns?: string[];
  keepAiEnabled?: boolean;
}

const ZONES: ZoneSpec[] = [
  { code: 'GATE_1', name: 'Cổng 1', building: 'Cổng', floor: 'G', type: 'gate', description: 'Khu vực Cổng 1' },
  { code: 'GATE_2', name: 'Cổng 2', building: 'Cổng', floor: 'G', type: 'gate', description: 'Khu vực Cổng 2' },
  { code: 'GATE_2A', name: 'Cổng 2A', building: 'Cổng', floor: 'G', type: 'gate', description: 'Khu vực Cổng 2A' },
  { code: 'GATE_3', name: 'Cổng 3', building: 'Cổng', floor: 'G', type: 'gate', description: 'Khu vực Cổng 3' },
  { code: 'A1_G', name: 'Tòa A – Tầng G', building: 'Tòa A', floor: 'G', type: 'corridor', description: 'Hành lang tầng G Tòa A' },
  { code: 'A1_L1', name: 'Tòa A – Tầng 1', building: 'Tòa A', floor: '1', type: 'corridor', description: 'Hành lang & Phòng họp tầng 1 Tòa A' },
  { code: 'A2_L1', name: 'Tòa A – Tầng 1 (Hội trường)', building: 'Tòa A', floor: '1', type: 'lobby', description: 'Khu vực Hội trường A phía sau tầng 1 Tòa A' },
  { code: 'A1_L2', name: 'Tòa A – Tầng 2', building: 'Tòa A', floor: '2', type: 'corridor', description: 'Hành lang & Phòng họp tầng 2 Tòa A' },
  { code: 'A_L5', name: 'Tòa A – Tầng 5 (Lớp học)', building: 'Tòa A', floor: '5', type: 'room', description: 'Khu vực lớp học tầng 5 Tòa A' },
  { code: 'ELEVATOR_MAIN', name: 'Tòa A – Thang máy giữa', building: 'Tòa A', floor: null, type: 'corridor', description: 'Khu vực thang máy giữa Tòa A' },
  { code: 'A_STUDENT', name: 'Tòa A – Khu sinh viên', building: 'Tòa A', floor: null, type: 'area', description: 'Khu sinh viên Tòa A' },
  { code: 'B1_G', name: 'Tòa B – Tầng G', building: 'Tòa B', floor: 'G', type: 'corridor', description: 'Hành lang tầng G Tòa B' },
];

const LEGACY_EMPTY_ZONES = ['GATE_MAIN', 'GATE_SIDE', 'IT_ROOM', 'SECURITY_LOBBY'];

const DAHUA_DOME = 'DH-IPC-HDBW3449R-ZS-IL';
const DAHUA_BULLET = 'DH-IPC-HFW3449E-AS-IL';

const CAMERAS: CameraSpec[] = [
  // Tòa A – Tầng G (9 cam AI)
  { code: 'G-1', name: 'G-1 Tòa A – Tầng G', ip: '10.43.31.222', zoneCode: 'A1_G', model: DAHUA_DOME, cabinet: 'A1-101', drawingNo: '1 - Phải', serial: 'CJ06EDFPAG9FFD0', tags: ['Hành lang'] },
  { code: 'G-2', name: 'G-2 Tòa A – Tầng G', ip: '10.43.31.223', zoneCode: 'A1_G', model: DAHUA_DOME, cabinet: 'A1-101', drawingNo: '2 - Phải', serial: 'CJ06EDFPAG31812', tags: ['Hành lang'] },
  { code: 'G-3', name: 'G-3 Tòa A – Tầng G', ip: '10.43.31.224', zoneCode: 'A1_G', model: DAHUA_DOME, cabinet: 'A1-101', drawingNo: '3 - Phải', serial: 'CJ06EDFPAGFB33C', tags: ['Hành lang'] },
  { code: 'G-4', name: 'G-4 Tòa A – Tầng G', ip: '10.43.31.225', zoneCode: 'A1_G', model: DAHUA_DOME, cabinet: 'A1-101', drawingNo: '6 - Phải', serial: 'CJ06EDFPAG695DC', tags: ['Hành lang'] },
  { code: 'G-5', name: 'G-5 Tòa A – Tầng G', ip: '10.43.31.226', zoneCode: 'A1_G', model: DAHUA_DOME, cabinet: 'A1-101', drawingNo: '8 - Phải', serial: 'CJ06EDFPAG2A002', tags: ['Hành lang'] },
  { code: 'G-6', name: 'G-6 Tòa A – Tầng G', ip: '10.43.31.227', zoneCode: 'A1_G', model: DAHUA_DOME, cabinet: 'A1-102', drawingNo: '1 - Trái', serial: 'CJ06EDFPAGF5903', tags: ['Hành lang'] },
  { code: 'G-7', name: 'G-7 Tòa A – Tầng G', ip: '10.43.31.228', zoneCode: 'A1_G', model: DAHUA_DOME, cabinet: 'A1-102', drawingNo: '2 - Trái', serial: 'CJ06EDFPAG68B9E', tags: ['Hành lang'] },
  { code: 'G-8', name: 'G-8 Tòa A – Tầng G', ip: '10.43.31.229', zoneCode: 'A1_G', model: DAHUA_DOME, cabinet: 'A1-102', drawingNo: '3 - Trái', serial: 'CJ06EDFPAG91A48', tags: ['Hành lang'] },
  { code: 'G-9', name: 'G-9 Tòa A – Tầng G', ip: '10.43.31.230', zoneCode: 'A1_G', model: DAHUA_DOME, cabinet: 'A1-102', drawingNo: '6 - Trái', serial: 'CJ06EDFPAG6E0E3', tags: ['Hành lang'] },

  // Tòa A – Tầng 1 (6 cam AI; T1-2 kiêm A103, T1-5 kiêm A102 + A114)
  { code: 'T1-1', name: 'T1-1 Tòa A – Tầng 1', ip: '10.43.31.231', zoneCode: 'A1_L1', model: DAHUA_DOME, cabinet: 'A1-101', drawingNo: '1 - Phải', serial: 'CJ06EDFPAG9CE85', tags: ['Hành lang'] },
  { code: 'T1-2', name: 'T1-2 Tòa A – Tầng 1', ip: '10.43.31.232', zoneCode: 'A1_L1', model: DAHUA_DOME, cabinet: 'A1-101', drawingNo: '3 - Phải', serial: 'CJ06EDFPAG5DBF5', tags: ['Phòng họp A103', 'Hành lang'], primaryRoomPatterns: ['A103', 'A.103', '103'] },
  { code: 'T1-3', name: 'T1-3 Tòa A – Tầng 1', ip: '10.43.31.233', zoneCode: 'A1_L1', model: DAHUA_DOME, cabinet: 'A1-101', drawingNo: '4 - Phải', serial: 'CJ06EDFPAG1B64A', tags: ['Hành lang'] },
  { code: 'T1-4', name: 'T1-4 Tòa A – Tầng 1', ip: '10.43.31.234', zoneCode: 'A1_L1', model: DAHUA_DOME, cabinet: 'A1-102', drawingNo: '1 - Trái', serial: 'CJ06EDFPAG8CB02', tags: ['Hành lang'] },
  { code: 'T1-5', name: 'T1-5 Tòa A – Tầng 1', ip: '10.43.31.235', zoneCode: 'A1_L1', model: DAHUA_DOME, cabinet: 'A1-102', drawingNo: '3 - Trái', serial: 'CJ06EDFPAGC8FA2', tags: ['Phòng họp A102', 'Phòng họp A114', 'Hành lang'], primaryRoomPatterns: ['A102', 'A.102', '102'], extraRoomPatterns: ['A114', 'A.114', '114'] },
  { code: 'T1-6', name: 'T1-6 Tòa A – Tầng 1', ip: '10.43.31.236', zoneCode: 'A1_L1', model: DAHUA_DOME, cabinet: 'A1-102', drawingNo: '4 - Trái', serial: 'CJ06EDFPAGD7AD5', tags: ['Hành lang'] },

  // Tòa A – Tầng 2 (1 cam AI; T2-1 kiêm A204bis)
  { code: 'T2-1', name: 'T2-1 Tòa A – Tầng 2', ip: '10.43.31.237', zoneCode: 'A1_L2', model: DAHUA_DOME, cabinet: 'A1-101', drawingNo: '1 - Phải', serial: 'CJ06EDFPAGE151D', tags: ['Phòng họp A204bis', 'Hành lang'], primaryRoomPatterns: ['A204bis', 'A204', '204'] },

  // Tòa A – Tầng 1 Hội trường (2 cam AI)
  { code: 'HT-1', name: 'HT-1 Hội trường A', ip: '10.43.31.238', zoneCode: 'A2_L1', model: DAHUA_DOME, cabinet: 'Tầng 2 hội trường', drawingNo: '3', serial: 'CJ06EDFPAG3F730', tags: ['Hội trường'], primaryRoomPatterns: ['HOI-TRUONG-A', 'Hội trường A'] },
  { code: 'HT-2', name: 'HT-2 Hội trường A', ip: '10.43.31.239', zoneCode: 'A2_L1', model: DAHUA_DOME, cabinet: 'Tầng 2 hội trường', drawingNo: '4', serial: 'CJ06EDFPAG3146A', tags: ['Hội trường'], primaryRoomPatterns: ['HOI-TRUONG-A', 'Hội trường A'] },

  // Tòa B – Tầng G (2 cam AI)
  { code: 'B1-1', name: 'B1-1 Tòa B – Tầng G', ip: '10.43.31.240', zoneCode: 'B1_G', model: DAHUA_DOME, cabinet: 'B1-PKT', drawingNo: '1', serial: 'CJ06EDFPAG5E54F', tags: ['Hành lang'] },
  { code: 'B1-2', name: 'B1-2 Tòa B – Tầng G', ip: '10.43.31.241', zoneCode: 'B1_G', model: DAHUA_DOME, cabinet: 'B1-PKT', drawingNo: '4', serial: 'CJ06EDFPAG29616', tags: ['Hành lang'] },

  // Các Cổng (12 cam AI)
  { code: 'Gate1-1', name: 'Gate1-1 Cổng 1', ip: '10.43.31.242', zoneCode: 'GATE_1', model: DAHUA_BULLET, cabinet: 'Tủ KT Cổng 1', drawingNo: '1', serial: 'CJ04F51PAG3CD75', tags: ['Cổng'] },
  { code: 'Gate1-2', name: 'Gate1-2 Cổng 1', ip: '10.43.31.243', zoneCode: 'GATE_1', model: DAHUA_BULLET, cabinet: 'Tủ KT Cổng 1', drawingNo: '2', serial: 'CJ04F51PAG245C5', tags: ['Cổng'] },
  { code: 'Gate1-3', name: 'Gate1-3 Cổng 1', ip: '10.43.31.244', zoneCode: 'GATE_1', model: DAHUA_BULLET, cabinet: 'Tủ KT Cổng 1', drawingNo: '3', tags: ['Cổng'] },
  { code: 'Gate2-1', name: 'Gate2-1 Cổng 2', ip: '10.43.31.245', zoneCode: 'GATE_2', model: DAHUA_BULLET, cabinet: 'Tủ KT Cổng 2', drawingNo: '1', serial: 'CJ04F51PAG4E4FC', tags: ['Cổng'] },
  { code: 'Gate2-2', name: 'Gate2-2 Cổng 2', ip: '10.43.31.246', zoneCode: 'GATE_2', model: DAHUA_BULLET, cabinet: 'Tủ KT Cổng 2', drawingNo: '2', serial: 'CJ102ADPAGD3FB3', tags: ['Cổng'] },
  { code: 'Gate2-3', name: 'Gate2-3 Cổng 2', ip: '10.43.31.247', zoneCode: 'GATE_2', model: DAHUA_BULLET, cabinet: 'Tủ KT Cổng 2', drawingNo: '3', serial: 'CJ102ADPAG55A8F', tags: ['Cổng'] },
  { code: 'Gate2-4', name: 'Gate2-4 Cổng 2', ip: '10.43.31.248', zoneCode: 'GATE_2', model: DAHUA_BULLET, cabinet: 'Tủ KT Cổng 2', drawingNo: '4', serial: 'CJ04F51PAGB83E8', tags: ['Cổng'] },
  { code: 'Gate2A-1', name: 'Gate2A-1 Cổng 2A', ip: '10.43.31.249', zoneCode: 'GATE_2A', model: DAHUA_BULLET, cabinet: 'Tủ KT Cổng 2A', drawingNo: '1', serial: 'CJ04F51PAG48614', tags: ['Cổng'] },
  { code: 'Gate2A-2', name: 'Gate2A-2 Cổng 2A', ip: '10.43.31.250', zoneCode: 'GATE_2A', model: DAHUA_BULLET, cabinet: 'Tủ KT Cổng 2A', drawingNo: '2', serial: 'CJ102ADPAG90637', tags: ['Cổng'] },
  { code: 'Gate2A-3', name: 'Gate2A-3 Cổng 2A', ip: '10.43.31.251', zoneCode: 'GATE_2A', model: DAHUA_BULLET, cabinet: 'Tủ KT Cổng 2A', drawingNo: '3', serial: 'CJ04F51PAG9C7D7', tags: ['Cổng'] },
  { code: 'Gate3-1', name: 'Gate3-1 Cổng 3', ip: '10.43.31.252', zoneCode: 'GATE_3', model: DAHUA_BULLET, cabinet: 'Tủ KT Cổng 3', drawingNo: '1', serial: 'CJ04F51PAG53711', tags: ['Cổng'] },
  { code: 'Gate3-2', name: 'Gate3-2 Cổng 3', ip: '10.43.31.253', zoneCode: 'GATE_3', model: DAHUA_BULLET, cabinet: 'Tủ KT Cổng 3', drawingNo: '2', serial: 'CJ04F51PAG3ED6C', tags: ['Cổng'] },

  // 8 cam an ninh cũ của trường (tag An ninh, vẫn bật AI)
  { code: 'CAM-TM-A-01', name: 'Camera thang máy giữa tòa A - 1', ip: '10.43.31.51', zoneCode: 'ELEVATOR_MAIN', deviceType: 'security_camera', brand: 'Samsung', tags: ['An ninh', 'Thang máy'], keepAiEnabled: true },
  { code: 'CAM-TM-A-02', name: 'Camera thang máy giữa tòa A - 2', ip: '10.43.31.52', zoneCode: 'ELEVATOR_MAIN', deviceType: 'security_camera', brand: 'Samsung', tags: ['An ninh', 'Thang máy'], keepAiEnabled: true },
  { code: 'CAM-SV-A-01', name: 'Camera khu sinh viên tòa A - 1', ip: '10.43.31.53', zoneCode: 'A_STUDENT', deviceType: 'security_camera', brand: 'Samsung', tags: ['An ninh', 'Khu sinh viên'], keepAiEnabled: true },
  { code: 'CAM-SV-A-02', name: 'Camera khu sinh viên tòa A - 2', ip: '10.43.31.54', zoneCode: 'A_STUDENT', deviceType: 'security_camera', brand: 'Samsung', tags: ['An ninh', 'Khu sinh viên'], keepAiEnabled: true },
  { code: 'CAM-SV-A-03', name: 'Camera khu sinh viên tòa A - 3', ip: '10.43.31.55', zoneCode: 'A_STUDENT', deviceType: 'security_camera', brand: 'Samsung', tags: ['An ninh', 'Khu sinh viên'], keepAiEnabled: true },
  { code: 'CAM-SV-A-04', name: 'Camera khu sinh viên tòa A - 4', ip: '10.43.31.56', zoneCode: 'A_STUDENT', deviceType: 'security_camera', brand: 'Samsung', tags: ['An ninh', 'Khu sinh viên'], keepAiEnabled: true },
  { code: 'CAM-A512', name: 'Camera lớp học A.512', ip: '192.168.31.27', zoneCode: 'A_L5', deviceType: 'security_camera', brand: 'Hikvision', tags: ['An ninh', 'Lớp học'], primaryRoomPatterns: ['A.512', 'A512'], keepAiEnabled: true },
  { code: 'CAM-A513', name: 'Camera lớp học A.513', ip: '192.168.31.28', zoneCode: 'A_L5', deviceType: 'security_camera', brand: 'Hikvision', tags: ['An ninh', 'Lớp học'], primaryRoomPatterns: ['A.513', 'A513'], keepAiEnabled: true },
];

const CAMERA_GROUPS: Array<{ code: string; name: string; description: string; deviceCodes: string[] }> = [
  {
    code: 'GRP_GATES',
    name: 'Cổng ra/vào',
    description: '12 camera AI tại Cổng 1, Cổng 2, Cổng 2A và Cổng 3',
    deviceCodes: ['Gate1-1', 'Gate1-2', 'Gate1-3', 'Gate2-1', 'Gate2-2', 'Gate2-3', 'Gate2-4', 'Gate2A-1', 'Gate2A-2', 'Gate2A-3', 'Gate3-1', 'Gate3-2'],
  },
  {
    code: 'GRP_TOA_A_HALL_MEETING',
    name: 'Hành lang & Phòng họp Tòa A',
    description: '16 camera AI hành lang & phòng họp tầng G, 1, 2 Tòa A',
    deviceCodes: ['G-1', 'G-2', 'G-3', 'G-4', 'G-5', 'G-6', 'G-7', 'G-8', 'G-9', 'T1-1', 'T1-2', 'T1-3', 'T1-4', 'T1-5', 'T1-6', 'T2-1'],
  },
  {
    code: 'GRP_HOI_TRUONG',
    name: 'Hội trường A',
    description: '2 camera AI khu vực Hội trường A (Tầng 1 Tòa A)',
    deviceCodes: ['HT-1', 'HT-2'],
  },
  {
    code: 'GRP_TOA_B',
    name: 'Tòa B',
    description: '2 camera AI hành lang tầng G Tòa B',
    deviceCodes: ['B1-1', 'B1-2'],
  },
  {
    code: 'GRP_TOA_A_SECURITY',
    name: 'Thang máy & Khu sinh viên Tòa A',
    description: '6 camera an ninh (Samsung) khu thang máy giữa và khu sinh viên Tòa A',
    deviceCodes: ['CAM-TM-A-01', 'CAM-TM-A-02', 'CAM-SV-A-01', 'CAM-SV-A-02', 'CAM-SV-A-03', 'CAM-SV-A-04'],
  },
  {
    code: 'GRP_CLASSROOMS',
    name: 'Lớp học Tòa A',
    description: '2 camera an ninh (Hikvision) tại lớp học A.512 và A.513',
    deviceCodes: ['CAM-A512', 'CAM-A513'],
  },
];

/**
 * Chuẩn hóa 12 khu vực (3 gốc: Cổng, Tòa A, Tòa B), 40 camera (giữ nguyên UUID/tọa độ/kênh),
 * gắn đa phòng cho T1-5 (A102 + A114), gắn tag An ninh cho 8 cam cũ và đồng bộ 6 nhóm camera.
 */
export class StandardizeCampusZonesAndCameras20261214000004 implements MigrationInterface {
  name = 'StandardizeCampusZonesAndCameras20261214000004';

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
    // 1. Upsert 12 chuẩn Zone theo zone_code
    const zoneIdByCode = new Map<string, string>();
    for (const z of ZONES) {
      const existing = (await q.query(
        `SELECT id FROM zones WHERE lower(zone_code) = lower($1) AND deleted_at IS NULL LIMIT 1`,
        [z.code],
      )) as Array<{ id: string }>;

      if (existing[0]?.id) {
        await q.query(
          `UPDATE zones
              SET zone_name = $2,
                  building = $3,
                  floor = $4,
                  zone_type = $5,
                  description = COALESCE(NULLIF($6, ''), description),
                  status = 'active',
                  updated_at = NOW()
            WHERE id = $1`,
          [existing[0].id, z.name, z.building, z.floor, z.type, z.description],
        );
        zoneIdByCode.set(z.code, existing[0].id);
      } else {
        const inserted = (await q.query(
          `INSERT INTO zones (zone_code, zone_name, zone_type, building, floor, description, status)
           VALUES ($1, $2, $3, $4, $5, $6, 'active')
           RETURNING id`,
          [z.code, z.name, z.type, z.building, z.floor, z.description],
        )) as Array<{ id: string }>;
        if (inserted[0]?.id) zoneIdByCode.set(z.code, inserted[0].id);
      }
    }

    // 2. Cập nhật tại chỗ 40 camera (giữ nguyên id, device_code, metadata_json.layout, camera_name...)
    const deviceIdByCode = new Map<string, string>();
    for (const cam of CAMERAS) {
      const rows = (await q.query(
        `SELECT id, room_id, metadata_json
           FROM iot_devices
          WHERE lower(device_code) = lower($1)
             OR ($2::text IS NOT NULL AND ip_address = $2)
          ORDER BY CASE WHEN lower(device_code) = lower($1) THEN 0 ELSE 1 END
          LIMIT 1`,
        [cam.code, cam.ip],
      )) as Array<{
        id: string;
        room_id: string | null;
        metadata_json: Record<string, unknown> | null;
      }>;
      if (!rows[0]) continue;

      const device = rows[0];
      deviceIdByCode.set(cam.code, device.id);

      const zoneId = zoneIdByCode.get(cam.zoneCode) ?? null;
      const primaryRoomId = cam.primaryRoomPatterns
        ? (await this.findRoomId(q, cam.primaryRoomPatterns)) ?? device.room_id
        : device.room_id;

      const extraRoomIds: string[] = [];
      if (cam.extraRoomPatterns) {
        const extraId = await this.findRoomId(q, cam.extraRoomPatterns);
        if (extraId) extraRoomIds.push(extraId);
      }
      const servedRoomIds = [
        ...(primaryRoomId ? [primaryRoomId] : []),
        ...extraRoomIds,
      ].filter((v, idx, arr) => arr.indexOf(v) === idx);

      const patchMeta: Record<string, unknown> = {
        tags: cam.tags,
      };
      if (cam.model) patchMeta.model = cam.model;
      if (cam.brand) patchMeta.brand = cam.brand;
      if (cam.cabinet) patchMeta.cabinet = cam.cabinet;
      if (cam.drawingNo) patchMeta.drawing_no = cam.drawingNo;
      if (cam.serial) patchMeta.serial_number = cam.serial;
      if (cam.keepAiEnabled) patchMeta.using_ai = true;
      if (servedRoomIds.length > 1) patchMeta.served_room_ids = servedRoomIds;

      await q.query(
        `UPDATE iot_devices
            SET device_name = $2,
                zone_id = COALESCE($3::uuid, zone_id),
                room_id = COALESCE($4::uuid, room_id),
                ip_address = COALESCE($5, ip_address),
                device_type = COALESCE($6, device_type),
                metadata_json = COALESCE(metadata_json, '{}'::jsonb) || $7::jsonb,
                updated_at = NOW()
          WHERE id = $1`,
        [
          device.id,
          cam.name,
          zoneId,
          primaryRoomId,
          cam.ip,
          cam.deviceType ?? null,
          JSON.stringify(patchMeta),
        ],
      );
    }

    // 3. Soft-delete 4 zone mẫu cũ nếu không còn thiết bị nào trỏ tới
    await q.query(
      `UPDATE zones
          SET deleted_at = NOW(), updated_at = NOW()
        WHERE deleted_at IS NULL
          AND zone_code = ANY($1::text[])
          AND NOT EXISTS (
            SELECT 1 FROM iot_devices d WHERE d.zone_id = zones.id
          )`,
      [LEGACY_EMPTY_ZONES],
    );

    // 4. Đồng bộ 6 nhóm camera trên /system-admin/camera-groups
    for (const grp of CAMERA_GROUPS) {
      const existing = (await q.query(
        `SELECT id FROM camera_groups WHERE lower(group_code) = lower($1) LIMIT 1`,
        [grp.code],
      )) as Array<{ id: string }>;

      let groupId = existing[0]?.id;
      if (groupId) {
        await q.query(
          `UPDATE camera_groups
              SET group_name = $2, description = $3, updated_at = NOW()
            WHERE id = $1`,
          [groupId, grp.name, grp.description],
        );
      } else {
        const inserted = (await q.query(
          `INSERT INTO camera_groups (group_code, group_name, description)
           VALUES ($1, $2, $3)
           RETURNING id`,
          [grp.code, grp.name, grp.description],
        )) as Array<{ id: string }>;
        groupId = inserted[0]?.id;
      }

      if (!groupId) continue;
      for (const devCode of grp.deviceCodes) {
        const devId = deviceIdByCode.get(devCode);
        if (!devId) continue;
        await q.query(
          `INSERT INTO camera_group_members (group_id, device_id)
           VALUES ($1, $2)
           ON CONFLICT (group_id, device_id) DO NOTHING`,
          [groupId, devId],
        );
      }
    }
  }

  public async down(): Promise<void> {
    // Giữ nguyên dữ liệu chuẩn hóa của thiết bị thật khi revert để tránh làm hỏng liên kết thực tế.
  }
}
