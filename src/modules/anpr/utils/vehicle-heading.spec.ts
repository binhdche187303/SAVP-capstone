import {
  gateDirectionOf,
  headingFromTrajectory,
  readsRearPlateOnly,
  usualCarHeading,
} from './vehicle-heading.js';

const track = (n: number, f: (k: number) => { y: number; s: number }) =>
  Array.from({ length: n }, (_, k) => {
    const { y, s } = f(k);
    return { timestamp: k, x: 0, y, w: s, h: s };
  });

describe('headingFromTrajectory', () => {
  it('khung xe to dần và xuống thấp dần là lại gần camera; ngược lại là đi xa', () => {
    expect(headingFromTrajectory(track(9, (k) => ({ y: 100 + k * 30, s: 50 + k * 10 })))).toBe('toward');
    expect(headingFromTrajectory(track(9, (k) => ({ y: 400 - k * 30, s: 150 - k * 10 })))).toBe('away');
  });

  it('điểm gửi lộn xộn thì xếp lại theo giờ', () => {
    const t = track(9, (k) => ({ y: 100 + k * 30, s: 50 + k * 10 }));
    expect(headingFromTrajectory([...t].reverse())).toBe('toward');
  });

  it('đứng yên, hai dấu hiệu trái nhau, thiếu điểm hoặc dữ liệu hỏng: không đoán', () => {
    expect(headingFromTrajectory(track(9, () => ({ y: 100, s: 50 })))).toBeNull();
    expect(headingFromTrajectory(track(9, (k) => ({ y: 400 - k * 30, s: 50 + k * 10 })))).toBeNull();
    expect(headingFromTrajectory(track(1, () => ({ y: 1, s: 50 })))).toBeNull();
    expect(headingFromTrajectory(undefined)).toBeNull();
    expect(headingFromTrajectory([{ timestamp: 1, x: 0, y: 1 }, { timestamp: 2, x: 0, y: 900 }])).toBeNull();
  });

  it('chỉ 2-3 điểm thì cả hai dấu hiệu phải cùng chiều', () => {
    expect(headingFromTrajectory(track(2, (k) => ({ y: 100 + k * 90, s: 50 + k * 30 })))).toBe('toward');
    expect(headingFromTrajectory(track(3, (k) => ({ y: 100, s: 50 + k * 30 })))).toBeNull();
  });
});

describe('gateDirectionOf: hướng nhìn của camera + hướng đi của xe', () => {
  it('camera hướng ra ngoài trường (leave): xe đi xa là ra, lại gần là vào', () => {
    expect(gateDirectionOf('leave', 'away')).toBe('leave');
    expect(gateDirectionOf('leave', 'toward')).toBe('enter');
  });
  it('camera hướng vào trong trường (enter): xe đi xa là vào, lại gần là ra', () => {
    expect(gateDirectionOf('enter', 'away')).toBe('enter');
    expect(gateDirectionOf('enter', 'toward')).toBe('leave');
  });
  it('không rõ hướng đi hoặc camera chưa đặt hướng: chỉ ghi nhận', () => {
    expect(gateDirectionOf('enter', null)).toBe('seen');
    expect(gateDirectionOf('seen', 'away')).toBe('seen');
    expect(gateDirectionOf(undefined, 'away')).toBe('seen');
  });
});

it('chỉ Gate2-1 và Gate2-4 có hướng quen thuộc của ô tô; camera khác không đoán', () => {
  expect(['Gate2-1', ' gate2-4 '].map(usualCarHeading)).toEqual(['toward', 'toward']);
  expect(['Gate2-2', 'Gate2-3', 'Gate2A-1', '', null].map(usualCarHeading)).toEqual([null, null, null, null, null]);
});

it('xe máy, xe đạp chỉ có biển sau', () => {
  expect(['motorbike', 'Motorcycle', 'bicycle'].map(readsRearPlateOnly)).toEqual([true, true, true]);
  expect(['car', 'truck', 'bus', undefined].map(readsRearPlateOnly)).toEqual([false, false, false, false]);
});
