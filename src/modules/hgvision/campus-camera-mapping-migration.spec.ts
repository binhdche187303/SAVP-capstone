import type { QueryRunner } from 'typeorm';
import { MapCampusHgvisionCameras20261206000001 } from '../../database/migrations/20261206000001-MapCampusHgvisionCameras.js';

const CAMERA = 'hgvision.camera_channel_map';
const PRESENCE = 'ivss.channel_presence_zone_map';
const GATE = 'ivss.channel_zone_map';
const DIRECTION = 'ivss.channel_direction_map';
const legacy = {
  'Camera 1': 1,
  'Camera 2': 7,
  'Camera phong IT': 6,
  'Camera sanh bao ve': 2,
  'Cong 1 huong ra': 3,
  'Cong 1 huong vao': 4,
  'Cong 2 huong vao': 5,
};

describe('Campus camera mapping migration', () => {
  let configs: Array<{
    config_key: string;
    config_json: Record<string, unknown>;
    is_active: boolean;
    value_type: string;
  }>;
  let devices: Array<{
    id: string;
    device_code: string;
    device_name: string;
    metadata_json: Record<string, unknown>;
    zone_id: string;
  }>;
  let query: jest.Mock<Promise<unknown[]>, [string, unknown[]?]>;
  const zones = [
    'A1_G',
    'A1_L1',
    'A1_L2',
    'A2_L1',
    'B1_G',
    'GATE_1',
    'GATE_2',
    'GATE_2A',
    'GATE_3',
  ].map((zone_code) => ({ id: `zone-${zone_code}`, zone_code }));
  const camera = (name: string, extra = {}) => ({
    id: `device-${name}`,
    device_code: name,
    device_name: `${name} Khu vực`,
    metadata_json: { camera_name: name },
    zone_id: 'old-zone',
    ...extra,
  });
  beforeEach(() => {
    configs = [
      {
        config_key: CAMERA,
        config_json: { ...legacy },
        is_active: true,
        value_type: 'json',
      },
      {
        config_key: PRESENCE,
        config_json: { 2: 'lobby', 6: 'it', 7: 'lift' },
        is_active: true,
        value_type: 'json',
      },
      {
        config_key: GATE,
        config_json: {
          3: 'gate-main',
          4: 'gate-main',
          5: 'gate-side',
          7: 'lift',
        },
        is_active: true,
        value_type: 'json',
      },
      {
        config_key: DIRECTION,
        config_json: { 3: 'leave', 4: 'enter', 5: 'enter' },
        is_active: true,
        value_type: 'json',
      },
    ];
    devices = [];
    query = jest.fn((sql: string) => {
      if (sql.startsWith('SELECT config_key')) return Promise.resolve(configs);
      if (sql.startsWith('SELECT id, device_code'))
        return Promise.resolve(devices);
      if (sql.startsWith('SELECT id, zone_code')) return Promise.resolve(zones);
      return Promise.resolve([]);
    });
  });
  const run = () =>
    new MapCampusHgvisionCameras20261206000001().up({
      query,
    } as unknown as QueryRunner);
  const writtenMap = (key: string): Record<string, unknown> => {
    const call = query.mock.calls.find(
      ([sql, params]) =>
        sql.startsWith('UPDATE system_configs') && params?.[0] === key,
    );
    return JSON.parse(call![1]![1] as string) as Record<string, unknown>;
  };

  it('cấp 32 kênh riêng, giữ 7 kênh cũ; camera cùng tầng được dùng chung khu vực', async () => {
    const names = [
      ...Array.from({ length: 9 }, (_, i) => `G-${i + 1}`),
      ...Array.from({ length: 6 }, (_, i) => `T1-${i + 1}`),
      'T2-1',
      'HT-1',
      'HT-2',
      'B1-1',
      'B1-2',
      'Gate1-1',
      'Gate1-2',
      'Gate1-3',
      'Gate2-1',
      'Gate2-2',
      'Gate2-3',
      'Gate2-4',
      'Gate2A-1',
      'Gate2A-2',
      'Gate2A-3',
      'Gate3-1',
      'Gate3-2',
    ];
    devices = names.map((n) => camera(n));
    await run();
    const map = writtenMap(CAMERA);
    expect(map).toMatchObject(legacy);
    expect(new Set(Object.values(map)).size).toBe(39);
    const presence = writtenMap(PRESENCE);
    for (let i = 1; i <= 6; i++)
      expect(presence[String(map[`T1-${i}`])]).toBe('zone-A1_L1');
    expect(writtenMap(GATE)[String(map['T1-1'])]).toBeUndefined();
    expect(writtenMap(GATE)[String(map['Gate1-1'])]).toBe('zone-GATE_1');
    expect(writtenMap(DIRECTION)[String(map['Gate1-3'])]).toBe('leave');
    expect(writtenMap(DIRECTION)[String(map['Gate2A-1'])]).toBe('leave');
    expect(writtenMap(DIRECTION)[String(map['Gate2A-2'])]).toBe('enter');
    expect(
      query.mock.calls.some(([sql]) =>
        /INSERT INTO iot_devices|SET status/.test(sql),
      ),
    ).toBe(false);
  });

  it('chuyển IT và sảnh bảo vệ về A1 tầng 1, giữ channel 6 và 2', async () => {
    devices = [
      camera('Camera phong IT', { device_name: 'Camera phòng IT' }),
      camera('Camera sanh bao ve'),
    ];
    await run();
    expect(writtenMap(CAMERA)['Camera phong IT']).toBe(6);
    expect(writtenMap(CAMERA)['Camera sanh bao ve']).toBe(2);
    expect(writtenMap(PRESENCE)).toMatchObject({
      2: 'zone-A1_L1',
      6: 'zone-A1_L1',
      7: 'lift',
    });
    expect(writtenMap(DIRECTION)).toMatchObject({ 2: 'seen', 6: 'seen' });
  });

  it('không chiếm kênh IVSS đã được dùng dù chưa có tên HGVision', async () => {
    configs[1].config_json['8'] = 'another-zone';
    devices = [camera('T1-1')];
    await run();
    expect(writtenMap(CAMERA)['T1-1']).toBe(9);
  });

  it('DB không có camera thật: không tạo thiết bị hoặc bản đồ giả', async () => {
    await run();
    expect(
      query.mock.calls.some(([sql]) =>
        /UPDATE iot_devices|UPDATE system_configs|INSERT INTO system_configs/.test(
          sql,
        ),
      ),
    ).toBe(false);
  });

  it('dừng khi kênh camera đang gán phòng họp để không làm lẫn nghiệp vụ', async () => {
    configs.push({
      config_key: 'ivss.channel_room_map',
      config_json: { 6: 'room-it' },
      is_active: true,
      value_type: 'json',
    });
    devices = [camera('Camera phong IT')];
    await expect(run()).rejects.toThrow('đã gán phòng họp');
  });

  it('dừng khi hai tên camera khác nhau dùng chung kênh', async () => {
    configs[0].config_json['T1-1'] = 6;
    devices = [camera('T1-1')];
    await expect(run()).rejects.toThrow('dùng chung');
  });
});
