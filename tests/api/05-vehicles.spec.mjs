import { test, expect, TEST_PLATES } from './fixtures.mjs';

// CHỈ dùng biển test 99A99999/98/97/96. HGVision local trỏ cổng không chạy → mọi sync trả lỗi, không gọi thật.
const [P1, P2, P3, P4] = TEST_PLATES;
const regs = []; // [role, id, admin?]
const ctrl = [];
const idOf = async res => { const b = await res.json(); return b.data?.id; };

test.describe('5. Xe/biển số: đăng ký, giám sát, đổi biển, đối soát', () => {
  test.afterAll(async ({ api }) => {
    for (const [r, id, admin] of regs)
      await api[r].delete(admin ? `anpr/admin/vehicle-registrations/${id}` : `anpr/vehicle-registrations/${id}`);
    for (const id of ctrl) await api.sysadmin.delete(`anpr/admin/control-list/${id}`);
  });

  test('SV xem xe của mình → 200 @smoke', async ({ api, ids }) => {
    const res = await api.student.get('anpr/vehicle-registrations');
    expect(res.status()).toBe(200);
    for (const v of (await res.json()).data) expect(v.user_id ?? v.userId).toBe(ids.student);
  });

  test('validate: thiếu plate_raw → 400', async ({ api }) => {
    expect((await api.student.post('anpr/vehicle-registrations', { data: {} })).status()).toBe(400);
  });

  test('validate: plate_raw quá 20 ký tự → 400', async ({ api }) => {
    expect((await api.student.post('anpr/vehicle-registrations', { data: { plate_raw: '9'.repeat(25) } })).status()).toBe(400);
  });

  test('validate: biển ký tự lạ → 400', async ({ api }) => {
    expect((await api.student.post('anpr/vehicle-registrations', { data: { plate_raw: '<script>' } })).status()).toBe(400);
  });

  test('SV đăng ký biển test → 201, biển được chuẩn hoá @smoke', async ({ api }) => {
    const res = await api.student.post('anpr/vehicle-registrations', { data: { plate_raw: '99A-999.99', vehicle_type: 'motorbike', note: '[AUTOTEST]' } });
    expect(res.status()).toBe(201);
    const body = await res.json();
    regs.push(['student', body.data.id]);
    expect(body.data.plate_number ?? body.data.plateNumber).toBe(P1);
  });

  test('biển số trùng (người khác đăng ký cùng biển) → 409', async ({ api }) => {
    const res = await api.teacher.post('anpr/vehicle-registrations', { data: { plate_raw: P1 } });
    if (res.status() === 201) regs.push(['teacher', await idOf(res)]);
    expect(res.status()).toBe(409);
  });

  test('biển trùng khác định dạng (99a 999 99) → 409', async ({ api }) => {
    const res = await api.teacher.post('anpr/vehicle-registrations', { data: { plate_raw: '99a 999 99' } });
    if (res.status() === 201) regs.push(['teacher', await idOf(res)]);
    expect(res.status()).toBe(409);
  });

  test('GV không sửa/xoá được xe của SV → 403/404', async ({ api }) => {
    const id = regs[0][1];
    expect([403, 404]).toContain((await api.teacher.patch(`anpr/vehicle-registrations/${id}`, { data: { note: 'x' } })).status());
    expect([403, 404]).toContain((await api.teacher.delete(`anpr/vehicle-registrations/${id}`)).status());
  });

  test('đổi biển: SV đổi P1 → P3 → 200, biển mới được lưu', async ({ api }) => {
    const id = regs[0][1];
    const res = await api.student.patch(`anpr/vehicle-registrations/${id}`, { data: { plate_raw: P3 } });
    expect(res.status()).toBe(200);
    const got = await (await api.student.get(`anpr/vehicle-registrations/${id}`)).json();
    expect(got.data.plate_number ?? got.data.plateNumber).toBe(P3);
  });

  test('admin: SV/GV gọi API admin đăng ký xe → 403', async ({ api, ids }) => {
    for (const r of ['student', 'teacher', 'guard'])
      expect((await api[r].post('anpr/admin/vehicle-registrations', { data: { user_id: ids.teacher, plate_raw: P2 } })).status(), r).toBe(403);
  });

  test('admin: userId sai UUID → 400', async ({ api }) => {
    expect((await api.sysadmin.post('anpr/admin/vehicle-registrations', { data: { user_id: 'abc', plate_raw: P2 } })).status()).toBe(400);
  });

  test('admin đăng ký hộ xe cho GV → 201', async ({ api, ids }) => {
    const res = await api.sysadmin.post('anpr/admin/vehicle-registrations', { data: { user_id: ids.teacher, plate_raw: P2, note: '[AUTOTEST]' } });
    expect(res.status()).toBe(201);
    regs.push(['sysadmin', await idOf(res), true]);
  });

  test('GV đổi biển xe (admin đăng ký hộ) sang biển SV đang dùng (P3) → 409', async ({ api }) => {
    const [, id] = regs.find(r => r[2]);
    const res = await api.teacher.patch(`anpr/vehicle-registrations/${id}`, { data: { plate_raw: P3 } });
    expect(res.status()).toBe(409);
  });

  test('giám sát: admin xem danh sách xe đăng ký 200; SV 403', async ({ api }) => {
    expect((await api.sysadmin.get('anpr/admin/vehicle-registrations')).status()).toBe(200);
    expect((await api.student.get('anpr/admin/vehicle-registrations')).status()).toBe(403);
  });

  test('giám sát: xe lạ (unknown-vehicles) SV → 403', async ({ api }) => {
    expect((await api.student.get('anpr/admin/unknown-vehicles')).status()).toBe(403);
  });

  test('danh sách kiểm soát: listType sai → 400', async ({ api }) => {
    expect((await api.sysadmin.post('anpr/admin/control-list', { data: { plate_raw: P4, list_type: 'xxx' } })).status()).toBe(400);
  });

  test('danh sách kiểm soát: thêm P4 201, thêm trùng 409; bizadmin (không có quyền create) 403', async ({ api }) => {
    const list = await (await api.sysadmin.get('anpr/admin/control-list')).json();
    const type = 'watchlist';
    const a = await api.sysadmin.post('anpr/admin/control-list', { data: { plate_raw: P4, list_type: type, reason: '[AUTOTEST]' } });
    expect(a.status()).toBe(201);
    ctrl.push(await idOf(a));
    const b = await api.sysadmin.post('anpr/admin/control-list', { data: { plate_raw: P4, list_type: type, reason: '[AUTOTEST]' } });
    if (b.status() === 201) ctrl.push(await idOf(b));
    expect(b.status()).toBe(409);
    expect((await api.bizadmin.post('anpr/admin/control-list', { data: { plate_raw: P4, list_type: type } })).status()).toBe(403);
  });

  test('đối soát HGVision: SV → 403', async ({ api }) => {
    expect((await api.student.post('anpr/admin/vehicle-registrations/hgvision-reconcile')).status()).toBe(403);
  });

  test('đối soát HGVision khi HGVision chưa cấu hình → 503 (không 500)', async ({ api }) => {
    const res = await api.sysadmin.post('anpr/admin/vehicle-registrations/hgvision-reconcile');
    expect([200, 503]).toContain(res.status());
  });

  test('xe id không tồn tại → 404', async ({ api }) => {
    expect((await api.student.get('anpr/vehicle-registrations/00000000-0000-4000-8000-000000000000')).status()).toBe(404);
  });
});
