import { ConfigService } from '@nestjs/config';
import { CcuService } from './ccu.service';
import type { RedisService } from '../redis/redis.service';

/** Redis giả trong bộ nhớ, chỉ các lệnh CcuService dùng. */
function fakeRedis() {
  const zsets = new Map<string, Map<string, number>>();
  const lists = new Map<string, string[]>();
  const hashes = new Map<string, Record<string, string>>();
  const z = (k: string) => zsets.get(k) ?? zsets.set(k, new Map()).get(k)!;
  const ok = <T>(v: T): Promise<T> => Promise.resolve(v);
  const client = {
    zadd: jest.fn((k: string, score: number, m: string) => {
      z(k).set(m, score);
      return ok(1);
    }),
    zremrangebyscore: jest.fn((k: string, _min: string, max: string) => {
      const lim = Number(max.replace('(', ''));
      let n = 0;
      for (const [m, s] of z(k)) {
        if (s < lim) {
          z(k).delete(m);
          n++;
        }
      }
      return ok(n);
    }),
    zcard: jest.fn((k: string) => ok(z(k).size)),
    rpush: jest.fn((k: string, v: string) => {
      const l = lists.get(k) ?? [];
      l.push(v);
      lists.set(k, l);
      return ok(l.length);
    }),
    lrange: jest.fn((k: string) => ok(lists.get(k) ?? [])),
    expire: jest.fn(() => ok(1)),
    hgetall: jest.fn((k: string) => ok({ ...(hashes.get(k) ?? {}) })),
    hset: jest.fn((k: string, v: Record<string, string>) => {
      hashes.set(k, { ...(hashes.get(k) ?? {}), ...v });
      return ok(1);
    }),
  };
  const service = { getClient: () => client } as unknown as RedisService;
  return { client, service };
}

function build(overrides: Record<string, unknown> = {}) {
  const redis = fakeRedis();
  const config = {
    get: (key: string, def: unknown) =>
      key in overrides ? overrides[key] : def,
  } as unknown as ConfigService;
  return { ccu: new CcuService(redis.service, config), redis };
}

const NOW = new Date(2026, 11, 9, 20, 0, 0).getTime();
const flush = () => new Promise((r) => setImmediate(r));

describe('CcuService', () => {
  it('đếm kết nối WebSocket, nhân viên khác nhau và khách riêng', async () => {
    const { ccu } = build();
    ccu.trackSocketConnect('s1', { type: 'employee', userId: 'u1' });
    ccu.trackSocketConnect('s2', { type: 'employee', userId: 'u1' }); // tab thứ 2
    ccu.trackSocketConnect('s3', { type: 'employee', userId: 'u2' });
    ccu.trackSocketConnect('s4', {
      type: 'guest',
      externalParticipantId: 'g1',
    });
    ccu.trackSocketConnect('s5', null);

    const snap = await ccu.getSnapshot(NOW);
    expect(snap).toMatchObject({ wsConnections: 5, wsUsers: 2, wsGuests: 1 });

    ccu.trackSocketDisconnect('s1');
    ccu.trackSocketDisconnect('s3');
    const after = await ccu.getSnapshot(NOW);
    expect(after).toMatchObject({ wsConnections: 3, wsUsers: 1, wsGuests: 1 });
  });

  it('activeUsers chỉ tính người gọi API trong cửa sổ thời gian', async () => {
    const { ccu } = build({ CCU_ACTIVE_WINDOW_SECONDS: 300 });
    ccu.recordHttpActivity('u1', NOW - 400_000); // ngoài cửa sổ 5 phút
    ccu.recordHttpActivity('u2', NOW - 60_000);
    ccu.recordHttpActivity('u3', NOW);
    await flush();

    const snap = await ccu.getSnapshot(NOW);
    expect(snap.activeUsers).toBe(2);
    expect(snap.activeWindowSeconds).toBe(300);
  });

  it('mỗi user chỉ ghi Redis tối đa 1 lần / 30 giây', async () => {
    const { ccu, redis } = build();
    ccu.recordHttpActivity('u1', NOW);
    ccu.recordHttpActivity('u1', NOW + 5_000);
    ccu.recordHttpActivity('u1', NOW + 31_000);
    await flush();
    expect(redis.client.zadd).toHaveBeenCalledTimes(2);
  });

  it('sample() lưu lịch sử và giữ đỉnh cao nhất trong ngày', async () => {
    const { ccu } = build();
    ccu.trackSocketConnect('s1', { type: 'employee', userId: 'u1' });
    ccu.trackSocketConnect('s2', { type: 'employee', userId: 'u2' });
    await ccu.sample(NOW);

    ccu.trackSocketDisconnect('s2');
    await ccu.sample(NOW + 60_000);

    const snap = await ccu.getSnapshot(NOW + 60_000);
    expect(snap.wsUsers).toBe(1);
    expect(snap.peakToday.date).toBe('2026-12-09');
    expect(snap.peakToday.wsUsers).toEqual({
      value: 2,
      at: new Date(NOW).toISOString(),
    });

    const history = await ccu.getHistory('2026-12-09');
    expect(history.map((p) => p.wsUsers)).toEqual([2, 1]);
  });

  it('lỗi Redis không làm hỏng request hay lấy mẫu', async () => {
    const { ccu, redis } = build();
    redis.client.zadd.mockRejectedValueOnce(new Error('down'));
    redis.client.zcard.mockRejectedValue(new Error('down'));
    redis.client.rpush.mockRejectedValue(new Error('down'));
    redis.client.hgetall.mockRejectedValue(new Error('down'));

    expect(() => ccu.recordHttpActivity('u1', NOW)).not.toThrow();
    await flush();
    await expect(ccu.sample(NOW)).resolves.toMatchObject({ activeUsers: 0 });
    await expect(ccu.getSnapshot(NOW)).resolves.toMatchObject({
      peakToday: { wsUsers: { value: 0, at: null } },
    });
  });

  it('CCU_METRICS_ENABLED=false thì không đếm gì', async () => {
    const { ccu, redis } = build({ CCU_METRICS_ENABLED: false });
    ccu.trackSocketConnect('s1', { type: 'employee', userId: 'u1' });
    ccu.recordHttpActivity('u1', NOW);
    await flush();
    expect(redis.client.zadd).not.toHaveBeenCalled();
    expect((await ccu.getSnapshot(NOW)).wsConnections).toBe(0);
  });
});
