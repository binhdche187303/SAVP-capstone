/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument */
import { DataSource } from 'typeorm';
import { SecurityAlertAutoResolveService } from './security-alert-auto-resolve.service.js';
import { DEFAULT_AUTO_RESOLVE_HOURS } from './security-alert-config.service.js';

const config = (enabled: boolean, hours: Record<string, number> = {}) =>
  ({
    getEffectiveAutoResolveEnabled: () =>
      Promise.resolve({ value: enabled, source: 'system_configs' }),
    getAutoResolveHours: () =>
      Promise.resolve({ ...DEFAULT_AUTO_RESOLVE_HOURS, ...hours }),
  }) as any;

describe('SecurityAlertAutoResolveService', () => {
  it('tắt trên màn hình → không đụng vào cơ sở dữ liệu', async () => {
    const query = jest.fn();
    const svc = new SecurityAlertAutoResolveService(
      { manager: { query } } as any,
      config(false),
    );
    expect(await svc.autoResolveExpired()).toEqual({ scanned: 0, resolved: 0 });
    expect(query).not.toHaveBeenCalled();
  });

  it('bật → đếm số cảnh báo đã đóng từ RETURNING', async () => {
    const query = jest.fn().mockResolvedValue([[{ id: 'a' }, { id: 'b' }], 2]);
    const svc = new SecurityAlertAutoResolveService(
      { manager: { query } } as any,
      config(true),
    );
    expect(await svc.autoResolveExpired()).toEqual({ scanned: 2, resolved: 2 });
  });
});

// Có TRUNCATE nên chỉ chạy khi TMP_DB_URL trỏ vào DB tên kết thúc bằng "_tmp"
// (cách dựng: xem empty-room-alert.service.spec.ts).
const describeDb = process.env.TMP_DB_URL?.endsWith('_tmp')
  ? describe
  : describe.skip;

describeDb('SecurityAlertAutoResolve trên PostgreSQL thật', () => {
  let ds: DataSource;
  const DEV = '00000000-0000-4000-8000-0000000000c1';
  const q = (s: string, p?: unknown[]): Promise<any[]> => ds.query(s, p);
  const run = (hours?: Record<string, number>) =>
    new SecurityAlertAutoResolveService(
      ds,
      config(true, hours),
    ).autoResolveExpired();
  const alert = (
    type: string,
    hoursAgo: number,
    o: { status?: string; lastSeenHoursAgo?: number; payload?: unknown } = {},
  ) =>
    q(
      `INSERT INTO security_alerts (alert_type, severity, status, dedupe_key, triggered_at, last_seen_at, payload_json)
       VALUES ($1, 'medium', $2, gen_random_uuid()::text, now() - $3 * interval '1 hour', now() - $4 * interval '1 hour', $5)`,
      [
        type,
        o.status ?? 'new',
        hoursAgo,
        o.lastSeenHoursAgo ?? hoursAgo,
        o.payload ? JSON.stringify(o.payload) : null,
      ],
    );
  const open = async () =>
    (
      await q(
        `SELECT alert_type t FROM security_alerts WHERE status <> 'resolved' ORDER BY 1`,
      )
    ).map((r) => r.t);

  beforeAll(async () => {
    ds = await new DataSource({
      type: 'postgres',
      url: process.env.TMP_DB_URL,
      extra: { max: 1 },
    }).initialize();
    await q(`SET session_replication_role = replica`);
  });
  afterAll(() => ds.destroy());
  beforeEach(() => q(`TRUNCATE security_alerts, iot_devices CASCADE`));

  it('mỗi loại đóng theo số giờ riêng', async () => {
    await alert('unknown_vehicle', 100);
    await alert('stranger', 100);
    await run();
    expect(await open()).toEqual(['unknown_vehicle']);
    const [r] = await q(
      `SELECT resolution_note n, resolved_at FROM security_alerts WHERE alert_type='stranger'`,
    );
    expect(r.n).toBe('Tự động đóng do không tái phát trong 24 giờ');
    expect(r.resolved_at).not.toBeNull();
  });

  it('0 giờ = không tự đóng, dù cũ đến đâu và dù đã tiếp nhận', async () => {
    await alert('person_watchlist_match', 9000);
    await alert('vehicle_control_match', 9000, { status: 'acknowledged' });
    await run();
    expect(await open()).toEqual([
      'person_watchlist_match',
      'vehicle_control_match',
    ]);
  });

  it('vẫn còn tái phát gần đây → chưa đóng', async () => {
    await alert('unknown_vehicle', 1500, { lastSeenHoursAgo: 2 });
    await run();
    expect(await open()).toEqual(['unknown_vehicle']);
  });

  it('loại không có trong cấu hình (bảo trì camera) → không đụng tới', async () => {
    await alert('device_maintenance', 9000);
    await run();
    expect(await open()).toEqual(['device_maintenance']);
  });

  it('lỗi thiết bị: còn mất kết nối thì giữ, có lại thì đóng', async () => {
    await q(
      `INSERT INTO iot_devices (id, device_code, device_name, device_type, status) VALUES ($1,'C1','C1','ip_camera','offline')`,
      [DEV],
    );
    await alert('device_error', 700, {
      payload: { offlineDevices: [{ deviceId: DEV }] },
    });
    await run();
    expect(await open()).toEqual(['device_error']);
    await q(`UPDATE iot_devices SET status='online'`);
    await run();
    expect(await open()).toEqual([]);
  });

  it('tồn đọng nhiều → đóng theo đợt 2000, cũ nhất trước', async () => {
    await q(`INSERT INTO security_alerts (alert_type, severity, status, dedupe_key, triggered_at, last_seen_at)
             SELECT 'unknown_vehicle','medium','new', g::text, now() - (200 + g) * interval '1 hour', now() - (200 + g) * interval '1 hour'
               FROM generate_series(1, 2500) g`);
    expect((await run()).resolved).toBe(2000);
    const [r] = await q(
      `SELECT max(dedupe_key::int) m FROM security_alerts WHERE status <> 'resolved'`,
    );
    expect(r.m).toBe(500);
    expect((await run()).resolved).toBe(500);
  });
});
