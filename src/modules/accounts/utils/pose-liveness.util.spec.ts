import { evaluatePoseLiveness } from './pose-liveness.util';

const imgs = (n = 5) => Array.from({ length: n }, (_, i) => Buffer.from(`img-${i}`));
const meta = (over: Record<string, object> = {}) => ({
  poses: {
    front: { yaw: 0.01, pitch: 0.0, manual: false },
    left: { yaw: -0.15, pitch: 0.0, manual: false },
    right: { yaw: 0.16, pitch: 0.01, manual: false },
    up: { yaw: 0.02, pitch: -0.08, manual: false },
    down: { yaw: 0.0, pitch: 0.09, manual: false },
    ...over,
  },
});

describe('evaluatePoseLiveness (ISO F11)', () => {
  it('quét đủ 5 góc, quay/ngẩng đúng hướng → passed', () => {
    const r = evaluatePoseLiveness('webcam_scan', meta(), imgs());
    expect(r).toMatchObject({ method: 'active_head_pose', result: 'passed', trust: 'client_reported', reasons: [] });
    expect(r.measured?.leftYawDelta).toBeCloseTo(-0.16);
  });

  it('ảnh in / không quay đầu (góc gần như không đổi) → failed', () => {
    const still = { yaw: 0.01, pitch: 0.0, manual: false };
    const r = evaluatePoseLiveness('webcam_scan', meta({ left: still, right: still, up: still, down: still }), imgs());
    expect(r.result).toBe('failed');
    expect(r.reasons).toEqual(expect.arrayContaining(['insufficient_head_turn', 'insufficient_head_tilt']));
  });

  it('cùng 1 ảnh gửi lặp lại, chụp tay, thiếu góc → failed', () => {
    const same = Array.from({ length: 5 }, () => Buffer.from('x'));
    expect(evaluatePoseLiveness('webcam_scan', meta(), same).reasons).toContain('duplicate_or_missing_images');
    expect(evaluatePoseLiveness('webcam_scan', meta({ up: { yaw: 0, pitch: -0.08, manual: true } }), imgs()).reasons).toContain('manual_capture');
    expect(evaluatePoseLiveness('webcam_scan', {}, imgs()).reasons).toContain('missing_pose_angles');
  });

  it('quản trị nhập hộ / 1 ảnh → not_checked', () => {
    expect(evaluatePoseLiveness('single_upload', undefined, imgs(1)).result).toBe('not_checked');
    expect(evaluatePoseLiveness('admin_import', undefined, imgs()).result).toBe('not_checked');
  });
});
