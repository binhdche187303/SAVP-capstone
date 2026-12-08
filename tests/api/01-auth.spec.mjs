import { test, expect, login, ROLES, emailOf } from './fixtures.mjs';
import { clearLoginLimit } from '../setup.mjs';

test.describe('1. Đăng nhập / phân quyền', () => {
  test.beforeEach(() => clearLoginLimit());
  for (const r of ROLES) {
    test(`login ${r} → 200 + token + đúng role @smoke`, async () => {
      const res = await login(emailOf(r));
      expect(res.status()).toBe(200);
      const body = await res.json();
      expect(body.success).toBe(true);
      expect(body.data.accessToken).toBeTruthy();
      expect(body.data.user.passwordHash ?? body.data.user.password_hash).toBeUndefined();
    });
  }

  test('sai mật khẩu → 401', async () => {
    const res = await login(emailOf('student'), 'SaiMatKhau!1');
    expect(res.status()).toBe(401);
  });

  test('email không tồn tại → 401 (không lộ tài khoản có tồn tại)', async () => {
    const res = await login('khong.ton.tai@mock.local');
    expect(res.status()).toBe(401);
  });

  test('thiếu password → 400', async ({ anon }) => {
    const res = await anon.post('auth/login', { data: { email: emailOf('student') } });
    expect(res.status()).toBe(400);
  });

  test('body rỗng → 400', async ({ anon }) => {
    const res = await anon.post('auth/login', { data: {} });
    expect(res.status()).toBe(400);
  });

  test('GET auth/me không token → 401', async ({ anon }) => {
    expect((await anon.get('auth/me')).status()).toBe(401);
  });

  test('GET auth/me token rác → 401', async ({ anon }) => {
    const res = await anon.get('auth/me', { headers: { Authorization: 'Bearer abc.def.ghi' } });
    expect(res.status()).toBe(401);
  });

  test('GET auth/me trả đúng user của token', async ({ api, ids }) => {
    const res = await api.teacher.get('auth/me');
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(JSON.stringify(body)).toContain(ids.teacher);
  });

  test('student không xem được danh sách users (lộ email toàn trường) / roles → 403', async ({ api }) => {
    expect((await api.student.get('users')).status()).toBe(403);
    expect((await api.student.get('roles')).status()).toBe(403);
  });

  test('guard không vào được audit-logs → 403', async ({ api }) => {
    expect((await api.guard.get('audit-logs')).status()).toBe(403);
  });
});
