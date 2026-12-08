import { test, expect } from './fixtures.mjs';

const tag = `[AUTOTEST] ${Date.now()}`;
const made = [];
// layout tối thiểu: chỉ ô ký 'người lập' (dùng người xuất) để qua rule ô ký bắt buộc
const layout = { signatures: [{ id: 'maker', authority: '', title: 'NGƯỜI LẬP BIỂU', mode: 'optional', useExporter: true, defaultSigner: null }] };

test.describe('4. Mẫu báo cáo (1 mẫu mỗi loại + 1 mẫu chung)', () => {
  test.afterAll(async ({ api }) => {
    for (const id of made) await api.sysadmin.delete(`report-templates/${id}`);
  });

  test('sysadmin xem danh sách mẫu → 200 @smoke', async ({ api }) => {
    const res = await api.sysadmin.get('report-templates');
    expect(res.status()).toBe(200);
    expect(Array.isArray((await res.json()).data)).toBe(true);
  });

  test('student/guard xem mẫu → 403', async ({ api }) => {
    for (const r of ['student', 'guard']) expect((await api[r].get('report-templates')).status(), r).toBe(403);
  });

  test('teacher/manager tạo mẫu → 403', async ({ api }) => {
    for (const r of ['teacher', 'manager'])
      expect((await api[r].post('report-templates', { data: { name: `${tag} ${r}`, reportTypes: ['vehicle'], layout } })).status(), r).toBe(403);
  });

  test('validate: thiếu tên → 400', async ({ api }) => {
    expect((await api.sysadmin.post('report-templates', { data: { reportTypes: ['vehicle'], layout } })).status()).toBe(400);
  });

  test('validate: loại báo cáo không tồn tại → 400', async ({ api }) => {
    expect((await api.sysadmin.post('report-templates', { data: { name: tag, reportTypes: ['khong-co'], layout } })).status()).toBe(400);
  });

  test('validate: reportTypes không phải mảng → 400', async ({ api }) => {
    expect((await api.sysadmin.post('report-templates', { data: { name: tag, reportTypes: 'vehicle', layout } })).status()).toBe(400);
  });

  test('trùng tên mẫu có sẵn → 409 TEMPLATE_NAME_TAKEN', async ({ api }) => {
    const first = (await (await api.sysadmin.get('report-templates')).json()).data[0];
    const res = await api.sysadmin.post('report-templates', { data: { name: ` ${first.name.toUpperCase()} `, reportTypes: ['vehicle'], layout } });
    expect(res.status()).toBe(409);
    expect(JSON.stringify(await res.json())).toContain('TEMPLATE_NAME_TAKEN');
  });

  test('loại đã có mẫu (staff-attendance) → 409 TEMPLATE_SCOPE_TAKEN', async ({ api }) => {
    const res = await api.sysadmin.post('report-templates', { data: { name: `${tag} staff`, reportTypes: ['staff-attendance'], layout } });
    expect(res.status()).toBe(409);
    expect(JSON.stringify(await res.json())).toContain('TEMPLATE_SCOPE_TAKEN');
  });

  test('tạo mẫu cho loại còn trống → 201, tạo lần 2 cùng loại → 409 @smoke', async ({ api }) => {
    const a = await api.sysadmin.post('report-templates', { data: { name: `${tag} vehicle`, reportTypes: ['vehicle'], layout } });
    expect(a.status()).toBe(201);
    made.push((await a.json()).data.id);
    const b = await api.sysadmin.post('report-templates', { data: { name: `${tag} vehicle 2`, reportTypes: ['vehicle'], layout } });
    if (b.status() === 201) made.push((await b.json()).data.id);
    expect(b.status()).toBe(409);
  });

  test('chỉ 1 mẫu chung (reportTypes rỗng): lần 1 201, lần 2 409', async ({ api }) => {
    const a = await api.sysadmin.post('report-templates', { data: { name: `${tag} chung`, reportTypes: [], layout } });
    expect(a.status()).toBe(201);
    made.push((await a.json()).data.id);
    const b = await api.sysadmin.post('report-templates', { data: { name: `${tag} chung 2`, reportTypes: [], layout } });
    if (b.status() === 201) made.push((await b.json()).data.id);
    expect(b.status()).toBe(409);
  });

  test('GET mẫu id không tồn tại → 404', async ({ api }) => {
    expect((await api.sysadmin.get('report-templates/00000000-0000-4000-8000-000000000000')).status()).toBe(404);
  });

  test('xoá mẫu: bizadmin xoá mẫu test → 200, xoá lại → 404', async ({ api }) => {
    const a = await api.bizadmin.post('report-templates', { data: { name: `${tag} xoa`, reportTypes: ['visitor'], layout } });
    expect(a.status()).toBe(201);
    const id = (await a.json()).data.id;
    expect((await api.bizadmin.delete(`report-templates/${id}`)).status()).toBe(200);
    expect((await api.bizadmin.delete(`report-templates/${id}`)).status()).toBe(404);
  });
});
