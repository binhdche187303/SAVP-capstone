import { DataRetentionService } from './data-retention.service.js';

const svcWith = (rows: Array<{ config_key: string; config_value: string }>, env: Record<string, unknown> = {}) =>
  new DataRetentionService(
    { query: jest.fn().mockResolvedValue(rows) } as never,
    {} as never,
    {} as never,
    { get: (k: string, d: unknown) => (k in env ? env[k] : d) } as never,
  );

describe('DataRetentionService (ISO F09)', () => {
  it('mặc định: bật, ảnh 90 ngày, nhật ký 365, audit theo AUDIT_LOG_RETENTION_DAYS', async () => {
    expect(await svcWith([], { AUDIT_LOG_RETENTION_DAYS: 400 }).loadPolicy()).toEqual({
      enabled: true, snapshotDays: 90, accessLogDays: 365, auditLogDays: 400,
    });
  });

  it('đọc giá trị trên trang cấu hình, bỏ qua giá trị dưới mức tối thiểu', async () => {
    const p = await svcWith([
      { config_key: 'data_retention_enabled', config_value: 'false' },
      { config_key: 'snapshot_retention_days', config_value: '30' },
      { config_key: 'access_log_retention_days', config_value: '5' },
    ]).loadPolicy();
    expect(p).toMatchObject({ enabled: false, snapshotDays: 30, accessLogDays: 365 });
  });

  it('tắt thì không xoá gì', async () => {
    const svc = svcWith([{ config_key: 'data_retention_enabled', config_value: 'false' }]);
    const r = await svc.run();
    expect(r).toMatchObject({ snapshots: 0, deviceEvents: 0, gateLogs: 0 });
  });
});
