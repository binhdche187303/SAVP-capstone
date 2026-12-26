/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-argument */
import { BadRequestException } from '@nestjs/common';
import { ClassAttendanceService } from './class-attendance.service.js';

/** system_configs giả trong bộ nhớ, đủ cho đọc/ghi/tắt khóa cấu hình. */
const build = (initial: Record<string, string> = {}) => {
  const store = new Map(Object.entries(initial));
  const query = jest.fn((sql: string, p: any[]) => {
    if (sql.includes('config_key = ANY')) {
      return Promise.resolve(
        [...store]
          .filter(([k]) => p[0].includes(k))
          .map(([config_key, config_value]) => ({ config_key, config_value })),
      );
    }
    if (sql.includes('INSERT INTO system_configs')) store.set(p[0], p[1]);
    if (sql.includes('is_active = false')) store.delete(p[0]);
    if (sql.includes('FOR UPDATE'))
      return Promise.resolve(store.has(p[0]) ? [{ id: p[0] }] : []);
    if (sql.includes('config_value = $2::text')) store.set(p[0], p[1]);
    return Promise.resolve([]);
  });
  const manager = { query };
  const svc = new ClassAttendanceService(
    { manager, transaction: (fn: any) => fn(manager) } as any,
    {} as any,
    {} as any,
  );
  jest
    .spyOn(svc as any, 'requireAnyPermission')
    .mockResolvedValue(new Set() as never);
  return { svc, store };
};

const START = 'class_attendance.default_start_time';
const LATE = 'class_attendance.late_threshold_minutes';
const SCOPE = { classId: 'c1', administrativeClass: 'K1' };

describe('ClassAttendanceService — cấu hình riêng từng lớp', () => {
  it('chỉ đổi ngưỡng đi muộn → KHÔNG ghi đè giờ vào học của thời khóa biểu', async () => {
    const { svc, store } = build({ [START]: '08:00', [LATE]: '10' });
    const r = await svc.updateSettings('u', {
      ...SCOPE,
      lateThresholdMinutes: 20,
    });
    expect(store.get(`${LATE}.c1.K1`)).toBe('20');
    expect(store.has(`${START}.c1.K1`)).toBe(false);
    expect(r.overrides).toEqual({
      classStartTime: false,
      lateThresholdMinutes: true,
      autoScanIntervalSeconds: false,
    });
    expect(r.lateThresholdMinutes).toBe(20);
  });

  it('gửi null → bỏ phần đặt riêng, quay về mặc định; mặc định chung giữ nguyên', async () => {
    const { svc, store } = build({
      [START]: '08:00',
      [LATE]: '10',
      [`${START}.c1.K1`]: '18:00',
      [`${LATE}.c1.K1`]: '20',
    });
    const r = await svc.updateSettings('u', {
      ...SCOPE,
      classStartTime: null,
      lateThresholdMinutes: null,
      autoScanIntervalSeconds: null,
    });
    expect([...store.keys()].sort()).toEqual([START, LATE].sort());
    expect(r.lateThresholdMinutes).toBe(10);
    expect(Object.values(r.overrides)).toEqual([false, false, false]);
  });

  it('null cho mặc định chung → từ chối', async () => {
    const { svc, store } = build({ [LATE]: '10' });
    await expect(
      svc.updateSettings('u', { lateThresholdMinutes: null }),
    ).rejects.toThrow(BadRequestException);
    expect(store.get(LATE)).toBe('10');
  });

  it.each([
    [{ classStartTime: '25:00' }],
    [{ lateThresholdMinutes: 241 }],
    [{ autoScanIntervalSeconds: 1 }],
    [{ lateThresholdMinutes: 5, autoScanIntervalSeconds: 1.5 }],
  ])('giá trị sai %j → từ chối, không ghi gì', async (body) => {
    const { svc, store } = build();
    await expect(
      svc.updateSettings('u', { ...SCOPE, ...body }),
    ).rejects.toThrow(BadRequestException);
    expect(store.size).toBe(0);
  });
});
