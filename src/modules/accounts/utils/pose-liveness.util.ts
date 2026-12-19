import { createHash } from 'crypto';

/**
 * ISO F11 (phần lưu kết quả) — đánh giá lại ở server bằng chứng "người thật" của lượt quét FaceID 5 góc.
 *
 * Màn quét webcam bắt người dùng quay trái/phải, ngẩng/cúi (thử thách chủ động) và gửi kèm góc đầu
 * (yaw/pitch) đo được ở mỗi ảnh. Server kiểm lại: đủ 5 góc, không chụp tay, góc lệch đúng hướng so với
 * ảnh nhìn thẳng, 5 ảnh khác nhau. Ảnh in phẳng / 1 ảnh gửi lặp lại khó qua được.
 *
 * GIỚI HẠN: góc đầu do trình duyệt báo (có thể bị giả mạo bằng công cụ) → `trust: 'client_reported'`.
 * Chưa phải liveness chuẩn ISO 30107 (cần thiết bị/SDK chống giả mạo) — chỉ lưu kết quả để hậu kiểm.
 */
export type LivenessResult = 'passed' | 'failed' | 'not_checked';

export interface LivenessEvidence {
  method: 'active_head_pose' | 'none';
  result: LivenessResult;
  trust: 'client_reported' | 'none';
  reasons: string[];
  checks?: {
    posesComplete: boolean;
    noManualCapture: boolean;
    yawTurn: boolean;
    pitchTilt: boolean;
    distinctImages: boolean;
  };
  measured?: { leftYawDelta: number; rightYawDelta: number; upPitchDelta: number; downPitchDelta: number };
  evaluatedAt: string;
}

// Lỏng hơn ngưỡng FE (turnYawDelta 0.12, tiltPitchDelta 0.06) 20% để không đánh trượt lượt quét hợp lệ.
const MIN_YAW_DELTA = 0.096;
const MIN_PITCH_DELTA = 0.048;
const POSES = ['front', 'left', 'right', 'up', 'down'] as const;

type PoseMeta = { yaw?: unknown; pitch?: unknown; manual?: unknown };
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export function evaluatePoseLiveness(
  source: string,
  clientMeta: unknown,
  images: Buffer[],
  now = new Date(),
): LivenessEvidence {
  const evaluatedAt = now.toISOString();
  if (source !== 'webcam_scan') {
    return { method: 'none', result: 'not_checked', trust: 'none', reasons: [`source:${source}`], evaluatedAt };
  }
  const poses = ((clientMeta as { poses?: Record<string, PoseMeta> } | null)?.poses ?? {}) as Record<string, PoseMeta>;
  const get = (k: string) => ({ yaw: num(poses[k]?.yaw), pitch: num(poses[k]?.pitch), manual: poses[k]?.manual === true });
  const p = Object.fromEntries(POSES.map((k) => [k, get(k)])) as Record<(typeof POSES)[number], ReturnType<typeof get>>;

  const reasons: string[] = [];
  const posesComplete = POSES.every((k) => p[k].yaw !== null && p[k].pitch !== null);
  if (!posesComplete) reasons.push('missing_pose_angles');
  const noManualCapture = POSES.every((k) => !p[k].manual);
  if (!noManualCapture) reasons.push('manual_capture');

  let measured: LivenessEvidence['measured'];
  let yawTurn = false;
  let pitchTilt = false;
  if (posesComplete) {
    const f = p.front;
    const dl = p.left.yaw! - f.yaw!;
    const dr = p.right.yaw! - f.yaw!;
    const du = p.up.pitch! - f.pitch!;
    const dd = p.down.pitch! - f.pitch!;
    measured = {
      leftYawDelta: +dl.toFixed(4),
      rightYawDelta: +dr.toFixed(4),
      upPitchDelta: +du.toFixed(4),
      downPitchDelta: +dd.toFixed(4),
    };
    // Trái/phải phải lệch đủ và NGƯỢC chiều nhau; ngẩng/cúi tương tự.
    yawTurn = Math.abs(dl) >= MIN_YAW_DELTA && Math.abs(dr) >= MIN_YAW_DELTA && Math.sign(dl) !== Math.sign(dr);
    pitchTilt = Math.abs(du) >= MIN_PITCH_DELTA && Math.abs(dd) >= MIN_PITCH_DELTA && Math.sign(du) !== Math.sign(dd);
    if (!yawTurn) reasons.push('insufficient_head_turn');
    if (!pitchTilt) reasons.push('insufficient_head_tilt');
  }
  const hashes = images.map((b) => createHash('sha256').update(b).digest('hex'));
  const distinctImages = images.length >= POSES.length && new Set(hashes).size === hashes.length;
  if (!distinctImages) reasons.push('duplicate_or_missing_images');

  const passed = posesComplete && noManualCapture && yawTurn && pitchTilt && distinctImages;
  return {
    method: 'active_head_pose',
    result: passed ? 'passed' : 'failed',
    trust: 'client_reported',
    reasons,
    checks: { posesComplete, noManualCapture, yawTurn, pitchTilt, distinctImages },
    ...(measured ? { measured } : {}),
    evaluatedAt,
  };
}
