import { biometricStaticGuard } from './biometric-static-guard.middleware';

const run = async (guard: ReturnType<typeof biometricStaticGuard>, path: string, method = 'GET') => {
  const res = { statusCode: 200, status(c: number) { this.statusCode = c; return this; }, end: jest.fn() };
  const next = jest.fn();
  await guard({ method, path } as never, res as never, next);
  return { status: res.statusCode, next: next.mock.calls.length > 0 };
};

describe('biometricStaticGuard (ISO F01)', () => {
  it('chặn 404 file là ảnh hồ sơ khuôn mặt', async () => {
    const ds = { query: jest.fn().mockResolvedValue([{ '?column?': 1 }]) };
    const r = await run(biometricStaticGuard(ds as never), '/123-abc.jpg');
    expect(r).toEqual({ status: 404, next: false });
    expect(ds.query.mock.calls[0][1]).toEqual(['avatars/123-abc.jpg']);
  });

  it('cho qua ảnh đại diện thường', async () => {
    const ds = { query: jest.fn().mockResolvedValue([]) };
    expect(await run(biometricStaticGuard(ds as never), '/a.jpg')).toEqual({ status: 200, next: true });
  });

  it('nhớ kết quả, không tra DB lại', async () => {
    const ds = { query: jest.fn().mockResolvedValue([]) };
    const g = biometricStaticGuard(ds as never);
    await run(g, '/a.jpg');
    await run(g, '/a.jpg');
    expect(ds.query).toHaveBeenCalledTimes(1);
  });

  it('lỗi DB thì chặn', async () => {
    const ds = { query: jest.fn().mockRejectedValue(new Error('down')) };
    expect(await run(biometricStaticGuard(ds as never), '/a.jpg')).toEqual({ status: 404, next: false });
  });
});
