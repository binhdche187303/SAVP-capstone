import { HgvisionGateHeadingService } from './hgvision-gate-heading.service';

describe('HgvisionGateHeadingService: thử lại ô tô chưa rõ hướng', () => {
  const toward = {
    points: [0, 1, 2, 3, 4].map((k) => ({ timestamp: k, x: 0, y: 100 + 40 * k, w: 50 + 20 * k, h: 50 + 20 * k })),
  };
  const make = (rows: unknown[], trajectory: unknown, provider = 'hgvision') => {
    const query = jest.fn((sql: string, _params?: unknown[]) =>
      Promise.resolve(sql.startsWith('SELECT') ? rows : []),
    );
    const getObjectTrajectory = jest.fn(() =>
      trajectory instanceof Error ? Promise.reject(trajectory) : Promise.resolve(trajectory),
    );
    const applyHeading = jest.fn().mockResolvedValue(undefined);
    const service = new HgvisionGateHeadingService(
      { getObjectTrajectory } as never,
      { onVehicleEvent: jest.fn(), applyHeading },
      { manager: { query } } as never,
      { get: (_k: string, d: unknown) => (_k === 'CAMERA_PROVIDER' ? provider : d) } as never,
    );
    return { service, query, getObjectTrajectory, applyHeading };
  };
  const row = { id: 'e1', object_id: 'o1', channel: '31' };

  it('có quỹ đạo đầy đủ thì ghi chiều', async () => {
    const t = make([row], toward);
    await t.service.retry();
    expect(t.getObjectTrajectory).toHaveBeenCalledWith('o1');
    expect(t.applyHeading).toHaveBeenCalledWith('e1', 31, 'toward');
  });

  it('vẫn chưa rõ thì đếm số lần thử, chỉ thử có giới hạn', async () => {
    const t = make([row], new Error('404'));
    await t.service.retry();
    expect(t.applyHeading).not.toHaveBeenCalled();
    const upd = t.query.mock.calls.find(([sql]) => sql.startsWith('UPDATE'))!;
    expect(upd[0]).toContain('headingTries');
    expect(upd[1]).toEqual(['e1']);
    expect(t.query.mock.calls[0][0]).toContain('headingTries');
  });

  it('không dùng HGVision thì không làm gì', async () => {
    const t = make([row], toward, 'ivss');
    await t.service.retry();
    expect(t.query).not.toHaveBeenCalled();
  });
});
