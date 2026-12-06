import { BadGatewayException } from '@nestjs/common';
import {
  HgvisionCameraImportService,
  zoneForCode,
} from './hgvision-camera-import.service.js';

describe('HgvisionCameraImportService', () => {
  const row = (code: string, ip: string) => ({
    code,
    ip,
    username: 'admin',
    password: 'x',
  });

  const make = (existingId: string | null = null, oldZone: Record<string, unknown> | null = null) => {
    const ds = {
      query: jest.fn((sql: string) => {
        if (sql.includes('SELECT zone_code, zone_name')) return Promise.resolve(oldZone ? [oldZone] : []);
        if (sql.includes('FROM iot_devices'))
          return Promise.resolve(existingId ? [{ id: existingId }] : []);
        if (sql.includes('FROM zones')) return Promise.resolve([]);
        if (sql.includes('INSERT INTO zones'))
          return Promise.resolve([{ id: 'z1' }]);
        if (sql.includes('INSERT INTO iot_devices'))
          return Promise.resolve([{ id: 'dev-new' }]);
        if (sql.includes('INSERT INTO camera_groups'))
          return Promise.resolve([{ id: 'grp-1' }]);
        return Promise.resolve([]);
      }),
    };
    const cameras = {
      listCameras: jest.fn().mockResolvedValue([{ name: 'G-2' }]),
      createCamera: jest.fn().mockResolvedValue({ name: 'x', h264: 'ok' }),
    };
    const svc = new HgvisionCameraImportService(ds as never, cameras as never);
    svc.forceH264 = jest.fn().mockResolvedValue({ ok: true });
    return { svc, ds, cameras };
  };

  it('ánh xạ tiền tố mã → khu vực', () => {
    expect(zoneForCode('G-1')?.code).toBe('A1_G');
    expect(zoneForCode('T1-6')?.code).toBe('A1_L1');
    expect(zoneForCode('T2-1')?.code).toBe('A1_L2');
    expect(zoneForCode('HT-2')?.code).toBe('A2_L1');
    expect(zoneForCode('B1-1')?.code).toBe('B1_G');
    expect(zoneForCode('Gate2A-3')?.code).toBe('GATE_2A');
    expect(zoneForCode('Gate2-3')?.code).toBe('GATE_2');
    expect(zoneForCode('X-1')).toBeNull();
    expect(zoneForCode('HGVISION-IT-ROOM')?.code).toBe('A1_L1');
    expect(zoneForCode('HGVISION-SECURITY-LOBBY')?.code).toBe('A1_L1');
  });

  it.each([
    ['HGVISION-IT-ROOM', 'Camera phong IT', '10.43.31.45'],
    ['HGVISION-SECURITY-LOBBY', 'Camera sanh bao ve', '10.43.31.39'],
  ])('thêm lại %s giữ mã SAVP, tên nguồn và khu vực A1 tầng 1', async (code, name, ip) => {
    const { svc, ds, cameras } = make('old-device');
    const result = await svc.import({ rows: [row(code, ip)], dryRun: false, pushToHg: true });
    expect(result.rows[0]).toMatchObject({ action: 'update', hg: 'created' });
    expect(svc.forceH264).not.toHaveBeenCalled();
    expect(cameras.createCamera).toHaveBeenCalledWith(expect.objectContaining({ name, ip, group: 'Khối A1 – Lầu 1' }));
    const update = (ds.query.mock.calls as Array<[string, unknown[]]>).find(([sql]) => sql.includes('UPDATE iot_devices'));
    expect(update?.[1][1]).toBe(code);
    expect(JSON.parse(update?.[1][4] as string)).toMatchObject({ camera_name: name });
    expect(ds.query.mock.calls.some(([sql]) => sql.includes('INSERT INTO iot_devices'))).toBe(false);
  });

  it('camera nguồn cũ đã có: không thêm trùng bằng mã thiết bị SAVP', async () => {
    const { svc, cameras } = make('old-device');
    cameras.listCameras.mockResolvedValue([{ name: 'Camera sanh bao ve' }]);
    const result = await svc.import({ rows: [row('HGVISION-SECURITY-LOBBY', '10.43.31.39')], dryRun: false, pushToHg: true });
    expect(result.rows[0].hg).toBe('exists');
    expect(svc.forceH264).not.toHaveBeenCalled();
    expect(cameras.createCamera).not.toHaveBeenCalled();
  });

  it.each([
    ['HGVISION-GATE-1-OUT', 'Cong 1 huong ra', '10.43.31.30', 'GATE_MAIN'],
    ['HGVISION-GATE-1-IN', 'Cong 1 huong vao', '10.43.31.32', 'GATE_MAIN'],
    ['HGVISION-GATE-2-IN', 'Cong 2 huong vao', '10.43.31.34', 'GATE_SIDE'],
  ])('khôi phục camera cổng %s với đúng tên nguồn, không đưa vào A1 tầng 1', async (code, name, ip, zone) => {
    const { svc, ds, cameras } = make('old-device');
    const result = await svc.import({ rows: [row(code, ip)], dryRun: false, pushToHg: true });
    expect(result.rows[0]).toMatchObject({ action: 'update', hg: 'created' });
    expect(zoneForCode(code)?.code).toBe(zone);
    expect(svc.forceH264).not.toHaveBeenCalled();
    expect(cameras.createCamera).toHaveBeenCalledWith(expect.objectContaining({ name, ip }));
    expect(ds.query.mock.calls.some(([sql]) => sql.includes('INSERT INTO iot_devices'))).toBe(false);
  });

  it('camera thang máy dùng tên Camera 2 và giữ khu vực đã gán, không tự đoán tầng', async () => {
    const { svc, ds, cameras } = make('old-lift', {
      zone_code: 'EXISTING_LIFT', zone_name: 'Thang máy', zone_type: 'area', building: 'A1', floor: null,
    });
    const result = await svc.import({ rows: [row('HGVISION-CAMERA-2', '10.43.31.51')], dryRun: false, pushToHg: true });
    expect(result.rows[0]).toMatchObject({ action: 'update', hg: 'created', zone: 'Thang máy' });
    expect(svc.forceH264).not.toHaveBeenCalled();
    expect(cameras.createCamera).toHaveBeenCalledWith(expect.objectContaining({ name: 'Camera 2', group: 'Thang máy' }));
    expect(ds.query.mock.calls.some(([sql]) => sql.includes('UPDATE system_configs'))).toBe(false);
  });

  it('thiếu khu vực thang máy: báo lỗi trước khi ghi DB hoặc gọi camera', async () => {
    const { svc, ds, cameras } = make();
    const result = await svc.import({ rows: [row('HGVISION-CAMERA-2', '10.43.31.51')], dryRun: false, pushToHg: true });
    expect(result.rows[0].action).toBe('error');
    expect(result.rows[0].message).toContain('kênh 7');
    expect(ds.query.mock.calls.some(([sql]) => /INSERT|UPDATE/.test(sql))).toBe(false);
    expect(cameras.createCamera).not.toHaveBeenCalled();
  });

  it('dryRun không ghi DB, báo lỗi theo dòng', async () => {
    const { svc, ds, cameras } = make();
    const r = await svc.import({
      rows: [
        row('G-1', '10.43.31.222'),
        row('ABC', '10.43.31.1'),
        row('G-3', '999.1.1.1'),
        row('G-1', '10.43.31.9'),
      ],
    });
    expect(r.rows.map((x) => x.action)).toEqual([
      'create',
      'error',
      'error',
      'error',
    ]);
    expect(
      ds.query.mock.calls.every(([sql]) => !/INSERT|UPDATE/.test(sql)),
    ).toBe(true);
    expect(cameras.createCamera).not.toHaveBeenCalled();
  });

  it('trùng mã/IP → cập nhật thiết bị cũ', async () => {
    const { svc, ds } = make('dev-1');
    const r = await svc.import({
      rows: [row('G-1', '10.43.31.222')],
      dryRun: false,
    });
    expect(r.rows[0].action).toBe('update');
    expect(
      ds.query.mock.calls.some(([sql]) => sql.includes('UPDATE iot_devices')),
    ).toBe(true);
  });

  it('đẩy HGVision: bỏ qua camera đã có, lỗi HGVision vẫn giữ thiết bị SAVP', async () => {
    const { svc, cameras } = make();
    cameras.createCamera.mockRejectedValueOnce(new Error('onvif'));
    const r = await svc.import({
      rows: [row('G-1', '10.43.31.222'), row('G-2', '10.43.31.223')],
      dryRun: false,
      pushToHg: true,
    });
    expect(r.rows[0]).toMatchObject({ action: 'create', hg: 'failed' });
    expect(r.rows[1]).toMatchObject({ action: 'create', hg: 'exists' });
    expect(cameras.createCamera).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'G-1',
        protocol: 'ONVIF',
        group: 'Khối A1 – Tầng trệt',
      }),
    );
  });

  it('thử lại khi ONVIF lỗi tạm (camera đang áp codec mới)', async () => {
    const { svc, cameras } = make();
    svc.onvifRetryDelayMs = 0;
    const onvifErr = new BadGatewayException({
      error: { code: 'HGVISION_ONVIF_FAILED' },
    });
    cameras.createCamera
      .mockRejectedValueOnce(onvifErr)
      .mockRejectedValueOnce(onvifErr);
    const r = await svc.import({
      rows: [row('G-1', '10.43.31.222')],
      dryRun: false,
      pushToHg: true,
    });
    expect(cameras.createCamera).toHaveBeenCalledTimes(3);
    expect(r.rows[0].hg).toBe('created');
  });

  it('ép H.264 cả camera đã có trên HGVision, báo cảnh báo khi đổi codec lỗi', async () => {
    const { svc } = make();
    (svc.forceH264 as jest.Mock).mockResolvedValue({
      ok: false,
      message: 'Không đổi được H.264: luồng phụ',
    });
    const r = await svc.import({
      rows: [row('G-2', '10.43.31.223')],
      dryRun: false,
      pushToHg: true,
    });
    expect(svc.forceH264).toHaveBeenCalledWith(
      '10.43.31.223',
      expect.any(String),
      expect.any(String),
    );
    expect(r.rows[0]).toMatchObject({
      hg: 'exists',
      message: 'Không đổi được H.264: luồng phụ',
    });
  });

  it('tự tạo nhóm camera theo khu vực và gán camera vào nhóm', async () => {
    const { svc, ds } = make();
    await svc.import({ rows: [row('T1-1', '10.43.31.231')], dryRun: false });
    const sqls = ds.query.mock.calls as Array<[string, unknown[]]>;
    const grp = sqls.find(([q]) => q.includes('INSERT INTO camera_groups'));
    expect(grp?.[1]).toEqual(['A1_L1', 'Khối A1 – Lầu 1', 'z1']);
    const mem = sqls.find(([q]) =>
      q.includes('INSERT INTO camera_group_members'),
    );
    expect(mem?.[1]).toEqual(['grp-1', 'dev-new']);
  });
});
