import type { QueryRunner } from 'typeorm';
import {
  REAL_CAMERAS,
  ReplaceMockCamerasWithRealInventory20261211000003,
} from '../../database/migrations/20261211000003-ReplaceMockCamerasWithRealInventory.js';

describe('ReplaceMockCamerasWithRealInventory20261211000003', () => {
  it('khai báo đủ 32 camera thật duy nhất từ 10.43.31.222 đến 10.43.31.253', () => {
    expect(REAL_CAMERAS).toHaveLength(32);
    const codes = new Set(REAL_CAMERAS.map((c) => c.code));
    const ips = new Set(REAL_CAMERAS.map((c) => c.ip));
    expect(codes.size).toBe(32);
    expect(ips.size).toBe(32);
    expect(REAL_CAMERAS[0]).toMatchObject({
      code: 'G-1',
      model: 'DH-IPC-HDBW3449R-ZS-IL',
      cabinet: 'A1-101',
      drawingNo: '1 - Phải',
      serial: 'CJ06EDFPAG9FFD0',
      ip: '10.43.31.222',
      zoneCode: 'A1_G',
    });
    expect(REAL_CAMERAS[22]).toMatchObject({
      code: 'Gate1-3',
      serial: null,
      ip: '10.43.31.244',
      zoneCode: 'GATE_1',
    });
    expect(REAL_CAMERAS[31]).toMatchObject({
      code: 'Gate3-2',
      model: 'DH-IPC-HFW3449E-AS-IL',
      cabinet: 'Tủ KT Cổng 3',
      drawingNo: '2',
      serial: 'CJ04F51PAG3ED6C',
      ip: '10.43.31.253',
      zoneCode: 'GATE_3',
    });
  });

  it('xóa toàn bộ camera ngoài danh sách 32 camera, tạo mới camera thiếu và gán nhóm khu vực', async () => {
    let seq = 1;
    const query = jest.fn((sql: string, params?: unknown[]) => {
      if (sql.includes('INSERT INTO zones')) {
        return Promise.resolve([{ id: `zone-${String(params?.[0])}` }]);
      }
      if (sql.includes('INSERT INTO camera_groups')) {
        return Promise.resolve([{ id: `group-${String(params?.[0])}` }]);
      }
      if (sql.includes('SELECT id FROM rooms')) {
        return Promise.resolve([{ id: `room-${String(params?.[0])}` }]);
      }
      if (sql.includes('INSERT INTO iot_devices')) {
        return Promise.resolve([{ id: `dev-${seq++}` }]);
      }
      return Promise.resolve([]);
    });

    await new ReplaceMockCamerasWithRealInventory20261211000003().up({
      query,
    } as unknown as QueryRunner);

    const calls = query.mock.calls;

    // 1. Xóa camera ngoài danh sách 32 mã (chỉ lọc các device_type camera, giữ nguyên hgvision_bridge)
    const delDevices = calls.find(([sql]) =>
      sql.includes('DELETE FROM iot_devices'),
    );
    expect(delDevices).toBeDefined();
    expect(delDevices?.[1]?.[0]).toEqual([
      'ip_camera',
      'door_camera',
      'room_camera',
      'anpr_camera',
      'face_camera',
    ]);
    expect(delDevices?.[1]?.[1]).toHaveLength(32);
    expect(delDevices?.[1]?.[1]).toContain('g-1');
    expect(delDevices?.[1]?.[1]).toContain('gate3-2');

    // 2. Xóa nhóm mock và xóa mềm zone mock
    expect(
      calls.some(([sql]) => sql.includes('DELETE FROM camera_groups')),
    ).toBe(true);
    expect(
      calls.some(
        ([sql]) =>
          sql.includes('UPDATE zones') && sql.includes('deleted_at = NOW()'),
      ),
    ).toBe(true);

    // 3. Tạo đủ 9 khu vực, 9 nhóm và 32 camera
    const zoneInserts = calls.filter(([sql]) =>
      sql.includes('INSERT INTO zones'),
    );
    const groupInserts = calls.filter(([sql]) =>
      sql.includes('INSERT INTO camera_groups'),
    );
    const deviceInserts = calls.filter(([sql]) =>
      sql.includes('INSERT INTO iot_devices'),
    );
    expect(zoneInserts).toHaveLength(9);
    expect(groupInserts).toHaveLength(9);
    expect(deviceInserts).toHaveLength(32);

    // Kiểm tra loại thiết bị: cổng là door_camera, trong nhà là ip_camera
    const g1Insert = deviceInserts.find(([, p]) => p?.[0] === 'G-1');
    expect(g1Insert?.[1]?.[2]).toBe('ip_camera');
    const gate1Insert = deviceInserts.find(([, p]) => p?.[0] === 'Gate1-1');
    expect(gate1Insert?.[1]?.[2]).toBe('door_camera');

    // Kiểm tra gán phòng + tag cho 3 camera IP 232, 235, 237
    const t12Insert = deviceInserts.find(([, p]) => p?.[5] === '10.43.31.232');
    expect(t12Insert?.[1]?.[4]).toBe('room-A103');
    expect(JSON.parse(t12Insert?.[1]?.[6] as string)).toMatchObject({
      tags: ['Phòng họp 103'],
    });

    const t15Insert = deviceInserts.find(([, p]) => p?.[5] === '10.43.31.235');
    expect(t15Insert?.[1]?.[4]).toBe('room-A102');
    expect(JSON.parse(t15Insert?.[1]?.[6] as string)).toMatchObject({
      tags: ['Phòng 102'],
    });

    const t21Insert = deviceInserts.find(([, p]) => p?.[5] === '10.43.31.237');
    expect(t21Insert?.[1]?.[4]).toBe('room-A204BIS');
    expect(JSON.parse(t21Insert?.[1]?.[6] as string)).toMatchObject({
      tags: ['Phòng 204'],
    });

    // Gán đủ 32 thành viên vào nhóm khu vực
    const memberInserts = calls.filter(([sql]) =>
      sql.includes('INSERT INTO camera_group_members'),
    );
    expect(memberInserts).toHaveLength(32);
  });

  it('cập nhật tại chỗ camera thật đã tồn tại và giữ nguyên layout đã chỉnh', async () => {
    const query = jest.fn((sql: string, params?: unknown[]) => {
      if (sql.includes('SELECT id FROM zones')) {
        return Promise.resolve([{ id: `zone-${String(params?.[0])}` }]);
      }
      if (sql.includes('SELECT id FROM camera_groups')) {
        return Promise.resolve([{ id: `group-${String(params?.[0])}` }]);
      }
      if (sql.includes('SELECT id, metadata_json FROM iot_devices')) {
        if (params?.[0] === 'G-1') {
          return Promise.resolve([
            {
              id: 'existing-g1',
              metadata_json: {
                layout: { floor_key: 'A1 - Tầng G', x: 999, y: 111, angle: 45 },
              },
            },
          ]);
        }
        return Promise.resolve([
          { id: `existing-${String(params?.[0])}`, metadata_json: null },
        ]);
      }
      return Promise.resolve([]);
    });

    await new ReplaceMockCamerasWithRealInventory20261211000003().up({
      query,
    } as unknown as QueryRunner);

    const calls = query.mock.calls;
    expect(calls.some(([sql]) => sql.includes('INSERT INTO iot_devices'))).toBe(
      false,
    );

    const updates = calls.filter(([sql]) => sql.includes('UPDATE iot_devices'));
    // 1 update ẩn bridge + 32 update camera
    expect(updates).toHaveLength(33);

    const g1Update = updates.find(([, p]) => p?.[0] === 'existing-g1');
    const g1Meta = JSON.parse(g1Update?.[1]?.[5] as string) as Record<
      string,
      unknown
    >;
    // Đã có layout tùy chỉnh -> không ghi đè layout
    expect(g1Meta.layout).toBeUndefined();
    expect(g1Meta).toMatchObject({
      source: 'hgvision',
      camera_name: 'G-1',
      model: 'DH-IPC-HDBW3449R-ZS-IL',
      serial: 'CJ06EDFPAG9FFD0',
      cabinet: 'A1-101',
      drawing_no: '1 - Phải',
    });

    const g2Update = updates.find(([, p]) => p?.[0] === 'existing-G-2');
    const g2Meta = JSON.parse(g2Update?.[1]?.[5] as string) as Record<
      string,
      unknown
    >;
    // Chưa có layout -> tự điền layout mặc định KTL
    expect(g2Meta.layout).toEqual({
      floor_key: 'A1 - Tầng G',
      x: 216,
      y: 159,
      angle: 270,
    });
  });
});
