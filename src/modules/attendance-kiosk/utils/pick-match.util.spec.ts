import { pickMatch } from './pick-match.util.js';

const res = (faceCount: number, ...pairs: [string, number][]) => ({
  faceCount,
  matches: pairs.map(([faceIdent, score]) => ({ faceIdent, score })),
});

describe('pickMatch', () => {
  it.each([
    ['không có mặt', res(0)],
    ['không ai khớp', res(1)],
    ['hai mặt trong ảnh', res(2, ['A', 0.95])],
    ['dưới ngưỡng', res(1, ['A', 0.59])],
    ['hai người điểm sát nhau', res(1, ['A', 0.8], ['B', 0.77])],
  ])('%s → null', (_ten, r) => expect(pickMatch(r, 0.6)).toBeNull());

  it('đúng ngưỡng thì nhận', () => {
    expect(pickMatch(res(1, ['A', 0.6]), 0.6)).toEqual({
      faceIdent: 'A',
      score: 0.6,
    });
  });

  it('hơn người thứ hai đúng 0,05 thì nhận', () => {
    expect(pickMatch(res(1, ['A', 0.8], ['B', 0.75]), 0.6)?.faceIdent).toBe(
      'A',
    );
  });

  it('nhiều ảnh đăng ký của cùng một người không tự cạnh tranh nhau', () => {
    const r = res(1, ['A', 0.81], ['A', 0.8], ['B', 0.6]);
    expect(pickMatch(r, 0.6)?.faceIdent).toBe('A');
  });

  it('không tin thứ tự HGVision trả về', () => {
    expect(pickMatch(res(1, ['B', 0.6], ['A', 0.9]), 0.6)?.faceIdent).toBe('A');
  });
});
