import { test, expect } from './fixtures.mjs';

// HGVision local không cấu hình/không chạy: chỉ kiểm tra phân quyền + xử lý lỗi, không có call thật.
test.describe('6. Camera / guard live', () => {
  test('guard gọi hgvision/cameras → không bị 401/403 (200 hoặc 503 khi HGVision tắt) @smoke', async ({ api }) => {
    expect([200, 503]).toContain((await api.guard.get('hgvision/cameras')).status());
  });

  test('HGVision tắt → 503 HGVISION_NOT_CONFIGURED, không 500', async ({ api }) => {
    const res = await api.guard.get('hgvision/cameras');
    test.skip(res.status() === 200, 'HGVision đang bật');
    expect(res.status()).toBe(503);
    expect((await res.json()).error.code).toBe('HGVISION_NOT_CONFIGURED');
  });

  test('student/teacher/employee xem camera → 403', async ({ api }) => {
    for (const r of ['student', 'teacher', 'employee'])
      expect((await api[r].get('hgvision/cameras')).status(), r).toBe(403);
  });

  test('live stream m3u8: student → 403, không token → 401', async ({ api, anon }) => {
    expect((await api.student.get('hgvision/live/Camera%201/index.m3u8')).status()).toBe(403);
    expect((await anon.get('hgvision/live/Camera%201/index.m3u8')).status()).toBe(401);
  });

  test('playback recordings: student → 403', async ({ api }) => {
    expect((await api.student.get('hgvision/playback/recordings')).status()).toBe(403);
  });

  test('hgvision/status (system read): guard → 403', async ({ api }) => {
    expect((await api.guard.get('hgvision/status')).status()).toBe(403);
  });

  test('chụp snapshot: student → 403', async ({ api }) => {
    expect((await api.student.post('hgvision/cameras/Camera%201/snapshot')).status()).toBe(403);
  });
});
