import { ShortCache } from './short-cache.util.js';

describe('ShortCache', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('cùng khóa trong thời hạn → chỉ tải một lần, kể cả khi hỏi cùng lúc', async () => {
    const load = jest.fn().mockResolvedValue(7);
    const c = new ShortCache<number>(1000);
    expect(await Promise.all([c.get('a', load), c.get('a', load)])).toEqual([
      7, 7,
    ]);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('hết hạn hoặc khác khóa → tải lại', async () => {
    const load = jest.fn().mockResolvedValue(7);
    const c = new ShortCache<number>(1000);
    await c.get('a', load);
    await c.get('b', load);
    jest.advanceTimersByTime(1001);
    await c.get('a', load);
    expect(load).toHaveBeenCalledTimes(3);
  });

  it('tải lỗi → không nhớ lỗi, lần sau thử lại', async () => {
    const load = jest
      .fn()
      .mockRejectedValueOnce(new Error('x'))
      .mockResolvedValue(7);
    const c = new ShortCache<number>(1000);
    await expect(c.get('a', load)).rejects.toThrow('x');
    expect(await c.get('a', load)).toBe(7);
  });

  it('giữ tối đa số khóa cho phép, bỏ khóa cũ nhất', async () => {
    const load = jest.fn().mockResolvedValue(7);
    const c = new ShortCache<number>(1000, 2);
    for (const k of ['a', 'b', 'c', 'c', 'a']) await c.get(k, load);
    expect(load).toHaveBeenCalledTimes(4);
  });
});
