import { describeUserAgent, MASKED, nameUuids, shapeAuditDetail, uuidsOf } from './audit-log-detail.util';

const row = (o: { old?: unknown; new?: unknown; meta?: unknown }) => ({
  old_value_json: o.old ?? null,
  new_value_json: o.new ?? null,
  metadata_json: o.meta ?? null,
});
const ID = '0a1b2c3d-0000-4000-8000-000000000001';

describe('shapeAuditDetail', () => {
  it('đổi cấu hình: khóa không đổi vẫn hiện để biết là cấu hình nào', () => {
    const shape = shapeAuditDetail({
      old_value_json: { key: 'grace_minutes', value: '5' },
      new_value_json: { key: 'grace_minutes', value: '6' },
      metadata_json: null,
    });
    expect(shape.changes).toEqual([{ key: 'value', before: '5', after: '6' }]);
    expect(shape.details).toEqual([{ key: 'key', value: 'grace_minutes' }]);
  });

  it('chỉ liệt kê trường thật sự đổi, kèm giá trị trước và sau', () => {
    const s = shapeAuditDetail(row({
      old: { roomName: 'A101', capacity: 20, location: { floor: 1 } },
      new: { roomName: 'A101', capacity: 30, location: { floor: 2 } },
    }));
    expect(s.changes).toEqual([
      { key: 'capacity', before: 20, after: 30 },
      { key: 'location.floor', before: 1, after: 2 },
    ]);
    expect(s.details).toEqual([]);
  });

  it('đọc được cặp before/after và oldValue/newValue nằm trong metadata', () => {
    expect(shapeAuditDetail(row({ meta: { before: { name: 'a' }, after: { name: 'b' } } })).changes)
      .toEqual([{ key: 'name', before: 'a', after: 'b' }]);
    expect(shapeAuditDetail(row({ meta: { key: 'k', oldValue: '5', newValue: '7' } }))).toMatchObject({
      changes: [{ key: 'value', before: '5', after: '7' }],
      details: [{ key: 'key', value: 'k' }],
    });
  });

  it('bản ghi tự động: tách yêu cầu khỏi dữ liệu gửi lên và bỏ lớp body', () => {
    const s = shapeAuditDetail(row({
      meta: { auto: true, method: 'DELETE', path: '/api/v1/zones/1', status: 409, error: 'Đang dùng', body: { zoneName: 'Sảnh' } },
    }));
    expect(s.request).toEqual({ method: 'DELETE', path: '/api/v1/zones/1', status: 409, error: 'Đang dùng' });
    expect(s.details).toEqual([{ key: 'zoneName', value: 'Sảnh' }]);
  });

  it('status nghiệp vụ (không phải mã HTTP) vẫn hiện ở thông tin kèm theo', () => {
    const s = shapeAuditDetail(row({ new: { status: 'completed' } }));
    expect(s.request).toBeNull();
    expect(s.details).toEqual([{ key: 'status', value: 'completed' }]);
    const t = shapeAuditDetail(row({ old: { status: 'in_progress' }, new: { status: 'completed' } }));
    expect(t.changes).toEqual([{ key: 'status', before: 'in_progress', after: 'completed' }]);
  });

  it('che mật khẩu, khóa, CCCD ở mọi cấp', () => {
    const s = shapeAuditDetail(row({
      old: { password: 'cu' },
      new: { password: 'moi', nested: { accessToken: 'x', idNumber: '0790' }, passed: true },
    }));
    expect(JSON.stringify(s)).not.toMatch(/moi|"cu"|0790/);
    expect(s.changes).toContainEqual({ key: 'password', before: MASKED, after: MASKED });
    expect(s.changes).toContainEqual({ key: 'passed', before: null, after: true });
  });

  it('dữ liệu lạ (null, mảng, chuỗi) không làm hỏng', () => {
    [null, [], 'x', 3].forEach((v) =>
      expect(shapeAuditDetail(row({ old: v, new: v, meta: v }))).toEqual({ request: null, changes: [], details: [] }));
  });

  it('thay mã bằng tên trong cả danh sách; mã lạ giữ nguyên', () => {
    const la = ID.replace(/1$/, '9');
    const s = shapeAuditDetail(row({ meta: { assignedPermissionIds: [ID, la], roomId: ID.toUpperCase() } }));
    expect(uuidsOf(s).sort()).toEqual([ID, la]);
    expect(nameUuids(s, new Map([[ID, 'Xem khu vực']])).details).toEqual([
      { key: 'assignedPermissionIds', value: ['Xem khu vực', la] },
      { key: 'roomId', value: 'Xem khu vực' },
    ]);
  });
});

it.each([
  ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36 Edg/126.0', 'Edge 126 · Windows'],
  ['Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Version/17.5 Mobile/15E148 Safari/604.1', 'Safari 17 · iPhone'],
  ['Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36', 'Chrome 120 · Android'],
  ['curl/8.23.0', 'curl/8.23.0'],
  ['scheduler-auto-complete', null],
  [null, null],
])('thiết bị: %s', (ua, expected) => expect(describeUserAgent(ua)).toBe(expected));
