/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call */
import { BadRequestException } from '@nestjs/common';
import { CameraTraceService } from './camera-trace.service.js';

const GROUP_ID = '11111111-1111-4111-8111-111111111111';
const DEVICE_ID = '22222222-2222-4222-8222-222222222222';
const CALLER = '33333333-3333-4333-8333-333333333333';
const range = { from: '2026-10-20T01:00:00.000Z', to: '2026-10-20T04:00:00.000Z' };

describe('CameraTraceService (họp 20/10 — truy vết theo camera/nhóm/khu vực)', () => {
  let service: CameraTraceService;
  let query: jest.Mock;
  let insert: jest.Mock;
  let roles: string[];
  let devices: any[];
  let events: any[];
  let cameraMap: Record<string, number>;
  let captured: Array<{ sql: string; params: any[] }>;

  beforeEach(() => {
    captured = [];
    roles = ['SYSTEM_ADMIN'];
    devices = [{ id: DEVICE_ID, device_code: 'CAM-A1', device_name: 'Camera cổng A' }];
    events = [];
    cameraMap = {};
    insert = jest.fn().mockResolvedValue(undefined);
    query = jest.fn().mockImplementation((sql: string, params: any[]) => {
      captured.push({ sql, params });
      if (sql.includes('FROM user_roles')) return Promise.resolve(roles.map((role_code) => ({ role_code })));
      if (sql.includes('WITH ev AS')) return Promise.resolve(events);
      if (sql.includes('SELECT config_json FROM system_configs')) return Promise.resolve([{ config_json: cameraMap }]);
      if (sql.includes('FROM iot_devices d')) return Promise.resolve(devices);
      return Promise.resolve([]);
    });
    service = new CameraTraceService({ query, manager: { insert } } as any);
  });

  const row = (over: any = {}) => ({
    id: 'e1',
    time: '2026-10-20T02:00:00.000Z',
    kind: 'zone',
    direction: 'appear',
    user_id: 'u1',
    user_name: 'Bùi Văn Long',
    employee_code: 'NV003',
    plate_number: null,
    room_name: null,
    device_id: DEVICE_ID,
    device_code: 'CAM-A1',
    device_name: 'Camera cổng A',
    zone_id: 'z1',
    zone_name: 'Tòa A',
    group_names: ['Tòa A', 'Cổng 1'],
    snapshot_event_id: 'snap1',
    ...over,
  });

  it('không chọn nhóm/camera/khu vực → 400 CAMERA_TRACE_FILTER_REQUIRED, không query', async () => {
    await expect(service.trace(CALLER, range as any)).rejects.toThrow(BadRequestException);
    expect(query).not.toHaveBeenCalled();
  });

  it('mốc kết thúc không sau mốc bắt đầu → 400', async () => {
    await expect(service.trace(CALLER, { groupId: GROUP_ID, from: range.to, to: range.from })).rejects.toThrow(BadRequestException);
  });

  it('khoảng > 31 ngày → 400', async () => {
    await expect(
      service.trace(CALLER, { groupId: GROUP_ID, from: '2026-08-01T00:00:00.000Z', to: '2026-10-01T00:00:00.000Z' }),
    ).rejects.toThrow(BadRequestException);
  });

  it('nhóm không có camera → trả rỗng, KHÔNG quét bảng sự kiện', async () => {
    devices = [];
    const r = await service.trace(CALLER, { groupId: GROUP_ID, ...range });
    expect(r).toEqual({ devices: [], events: [], page: 1, limit: 100, hasMore: false, total: 0 });
    expect(captured.some((c) => c.sql.includes('WITH ev AS'))).toBe(false);
  });

  it('truyền đúng id nhóm vào bước resolve camera và id camera vào truy vấn sự kiện', async () => {
    events = [row()];
    await service.trace(CALLER, { groupId: GROUP_ID, ...range });
    const resolve = captured.find((c) => c.sql.includes('FROM iot_devices d'))!;
    expect(resolve.params).toEqual([null, [GROUP_ID]]);
    const evq = captured.find((c) => c.sql.includes('WITH ev AS'))!;
    expect(evq.params[0]).toEqual([DEVICE_ID]);
    expect(evq.sql).toContain('FROM gate_access_logs');
    expect(evq.sql).toContain('FROM zone_presence_events');
    expect(evq.sql).toContain("p.event_type <> 'count'");
  });

  it('map đủ thông tin nguồn camera: camera, khu vực, nhóm, ảnh bằng chứng', async () => {
    events = [row()];
    const r = await service.trace(CALLER, { deviceId: DEVICE_ID, ...range });
    expect(r.devices).toEqual([{ id: DEVICE_ID, deviceCode: 'CAM-A1', deviceName: 'Camera cổng A' }]);
    expect(r.events[0]).toEqual({
      id: 'e1',
      time: '2026-10-20T02:00:00.000Z',
      kind: 'zone',
      direction: 'appear',
      userId: 'u1',
      userName: 'Bùi Văn Long',
      employeeCode: 'NV003',
      plateNumber: null,
      roomName: null,
      deviceId: DEVICE_ID,
      deviceCode: 'CAM-A1',
      deviceName: 'Camera cổng A',
      zoneId: 'z1',
      zoneName: 'Tòa A',
      groupNames: ['Tòa A', 'Cổng 1'],
      snapshotEventId: 'snap1',
    });
  });

  it('tên nguồn trong metadata ánh xạ được camera có tên hiển thị kèm khu vực', async () => {
    devices = [{ id: DEVICE_ID, device_code: 'T1-1', device_name: 'T1-1 Khối A1 – Lầu 1', metadata_json: { camera_name: 'T1-1' }, zone_id: GROUP_ID }];
    cameraMap = { 'T1-1': 17 };
    await service.trace(CALLER, { deviceId: DEVICE_ID, ...range });
    const evq = captured.find(c => c.sql.includes('WITH ev AS'))!;
    expect(JSON.parse(evq.params.at(-1))).toEqual([{ channel_id: '17', id: DEVICE_ID, zone_id: GROUP_ID }]);
    expect(evq.sql).toContain("g_camera.channel_id = source.payload_json->>'channelId'");
    expect(evq.sql).toContain("p.metadata_json->>'channelId'");
  });

  it('tên camera có dấu trong SAVP vẫn đối chiếu đúng tên không dấu trên máy chủ', async () => {
    devices = [{ id: DEVICE_ID, device_code: 'HGVISION-IT-ROOM', device_name: 'Camera phòng IT' }];
    cameraMap = { 'Camera phong IT': 6 };
    await service.trace(CALLER, { deviceId: DEVICE_ID, ...range });
    const evq = captured.find(c => c.sql.includes('WITH ev AS'))!;
    expect(JSON.parse(evq.params.at(-1))[0].channel_id).toBe('6');
  });

  describe('mỗi lượt camera thấy chỉ hiện một dòng, đúng nơi', () => {
    const sqlOf = async () => {
      await service.trace(CALLER, { deviceId: DEVICE_ID, ...range });
      return captured.find((c) => c.sql.includes('WITH ev AS'))!.sql.replace(/\s+/g, ' ');
    };

    it('dòng hiện diện khu vực sinh ra từ một lượt khuôn mặt thì không lặp lại lượt đó', async () => {
      // Chỉ dò sự kiện gốc trong đúng khoảng thời gian đang tra, không đọc cả bảng sự kiện.
      expect(await sqlOf()).toMatch(
        /FROM zone_presence_events p .*NOT EXISTS \( ?SELECT 1 FROM iot_device_events source WHERE source\.event_type = \$4 AND source\.event_time >= \$2 AND source\.event_time < \$3 AND source\.id::text = p\.metadata_json->>'sourceEventId'\)/,
      );
    });

    it('lượt khuôn mặt đã có trong nhật ký cổng thì chỉ hiện ở dòng cổng', async () => {
      expect(await sqlOf()).toMatch(/NOT EXISTS \( ?SELECT 1 FROM gate_access_logs gl WHERE gl\.event_id = e\.id/);
    });

    it('camera hành lang chỉ ghi "Phòng họp" cho người có trong thành phần họp; người đi ngang là khu vực, không kèm tên phòng', async () => {
      const sql = await sqlOf();
      // meeting_id vẫn được ghi cho người đi ngang lúc phòng đang họp ⇒ không dùng nó để phân biệt.
      expect(sql).not.toContain('e.meeting_id IS NOT NULL');
      expect(sql).toContain("(e.payload_json->>'matchState' = 'matched' OR COALESCE(ez.zone_type, '') <> 'corridor')");
      expect(sql).toMatch(/CASE WHEN in_room\.yes THEN 'meeting' ELSE 'zone' END/);
      expect(sql).toMatch(/CASE WHEN in_room\.yes THEN r\.room_name END/);
    });

    it('người lạ không nhận diện được thì không gộp với người khác trong cùng phút', async () => {
      expect(await sqlOf()).toMatch(/CASE WHEN kind = 'gate' OR user_id IS NULL THEN id ELSE date_trunc\('minute', ev_time\)::text END/);
    });
  });

  it('phân trang: lấy limit+1 dòng để biết còn trang sau', async () => {
    events = [row({ id: 'a' }), row({ id: 'b' }), row({ id: 'c' })];
    const r = await service.trace(CALLER, { groupId: GROUP_ID, ...range, limit: 2 });
    expect(r.events.map((e) => e.id)).toEqual(['a', 'b']);
    expect(r.hasMore).toBe(true);
    const evq = captured.find((c) => c.sql.includes('WITH ev AS'))!;
    expect(evq.params.slice(4, 6)).toEqual([3, 0]); // limit+1, offset
  });

  it('SYSTEM_ADMIN: không giới hạn phạm vi người; MANAGER: chỉ người cùng phòng ban/cấp dưới', async () => {
    await service.trace(CALLER, { groupId: GROUP_ID, ...range });
    expect(captured.find((c) => c.sql.includes('WITH ev AS'))!.sql).not.toContain('direct_manager_id');

    captured.length = 0;
    roles = ['MANAGER'];
    await service.trace(CALLER, { groupId: GROUP_ID, ...range });
    const evq = captured.find((c) => c.sql.includes('WITH ev AS'))!;
    expect(evq.sql).toContain('direct_manager_id');
    expect(evq.params).toContain(CALLER);
  });

  describe('lọc + sắp xếp phía máy chủ (áp dụng trên toàn bộ kết quả, không chỉ 1 trang)', () => {
    const evSql = () => captured.find((c) => c.sql.includes('WITH ev AS'))!;

    it('mặc định: mới nhất trước (time DESC), id làm tiêu chí phụ để phân trang ổn định', async () => {
      await service.trace(CALLER, { deviceId: DEVICE_ID, ...range });
      expect(evSql().sql).toContain('ORDER BY x.ev_time DESC NULLS LAST, x.ev_time DESC, x.id');
    });

    it('sortBy/sortDir chỉ nhận cột trong whitelist và đưa vào ORDER BY', async () => {
      await service.trace(CALLER, { deviceId: DEVICE_ID, ...range, sortBy: 'person', sortDir: 'asc' });
      expect(evSql().sql).toContain('ORDER BY lower(COALESCE(u.full_name, x.plate_number)) ASC NULLS LAST');
    });

    it('kind + q là tham số ràng buộc (không nối chuỗi) và ký tự LIKE được escape', async () => {
      await service.trace(CALLER, { deviceId: DEVICE_ID, ...range, kind: 'gate', q: '50%_a' });
      const { sql, params } = evSql();
      expect(sql).toMatch(/x\.kind = ANY\(\$\d+::text\[\]\)/);
      expect(sql).toContain('u.full_name ILIKE');
      expect(sql).not.toContain('50%_a');
      expect(params).toContainEqual(['gate']);
      expect(params).toContain('%50\\%\\_a%');
    });

    it('lọc hướng + đối tượng chỉ dùng biểu thức whitelist', async () => {
      await service.trace(CALLER, { deviceId: DEVICE_ID, ...range, direction: ['in', 'out'], subject: 'vehicle' } as any);
      const { sql } = evSql();
      expect(sql).toContain("lower(COALESCE(x.direction, '')) IN ('in', 'enter') OR lower(COALESCE(x.direction, '')) IN ('out', 'exit', 'leave')");
      expect(sql).toContain("x.user_id IS NULL AND COALESCE(x.plate_number, '') <> ''");
    });

    it('trả total (tổng trên mọi trang) và hasMore theo limit', async () => {
      events = [row({ id: 'a', total_count: '7' }), row({ id: 'b', total_count: '7' }), row({ id: 'c', total_count: '7' })];
      const r = await service.trace(CALLER, { deviceId: DEVICE_ID, ...range, limit: 2 });
      expect(r.total).toBe(7);
      expect(r.hasMore).toBe(true);
      expect(r.events).toHaveLength(2);
    });

    it('MANAGER + lọc: chỉ số tham số không bị lệch (scope + kind dùng $n khác nhau)', async () => {
      roles = ['MANAGER'];
      await service.trace(CALLER, { deviceId: DEVICE_ID, ...range, kind: 'zone', q: 'long' });
      const { sql, params } = evSql();
      const refs = [...sql.matchAll(/\$(\d+)/g)].map((m) => Number(m[1]));
      expect(Math.max(...refs)).toBe(params.length);
      expect(params).toContain(CALLER);
    });
  });

  it('ghi audit camera_trace.view; lỗi ghi audit không làm hỏng kết quả', async () => {
    insert.mockRejectedValueOnce(new Error('db down'));
    await expect(service.trace(CALLER, { groupId: GROUP_ID, ...range })).resolves.toBeDefined();
    expect(insert).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ actionType: 'camera_trace.view', entityId: GROUP_ID }),
    );
  });
});
