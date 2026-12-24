/** Hướng đi của xe so với camera: 'toward' = lại gần, 'away' = đi xa. */
export type VehicleHeading = 'toward' | 'away';

export interface TrajectoryPoint {
  timestamp: number;
  y: number;
  w?: number;
  h?: number;
}

/** Khung xe phải to lên / nhỏ đi ít nhất chừng này mới tính là đổi khoảng cách. */
const MIN_SIZE_RATIO = 1.15;
/** Độ dời theo chiều dọc khung hình, tính theo cỡ khung xe. */
const MIN_SHIFT = 0.25;
/** Ít điểm hơn mức này thì cả hai dấu hiệu phải cùng chiều. */
const FEW_POINTS = 4;

const median = (a: number[]): number =>
  [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];

/**
 * Suy hướng đi từ quỹ đạo HGVision: xe lại gần thì khung to dần và xuống thấp dần trong hình.
 * So 1/3 đầu với 1/3 cuối; dấu hiệu yếu hoặc trái nhau thì trả null, không đoán.
 */
export function headingFromTrajectory(
  points: TrajectoryPoint[] | null | undefined,
): VehicleHeading | null {
  const p = (Array.isArray(points) ? points : [])
    .map((q) => ({
      t: Number(q.timestamp),
      y: Number(q.y),
      size: Math.sqrt(Number(q.w) * Number(q.h)),
    }))
    .filter((q) => Number.isFinite(q.t) && Number.isFinite(q.y) && q.size > 0)
    .sort((a, b) => a.t - b.t);
  if (p.length < 2) return null;
  const n = Math.max(1, Math.floor(p.length / 3));
  const head = p.slice(0, n);
  const tail = p.slice(-n);
  const size0 = median(head.map((q) => q.size));
  const size1 = median(tail.map((q) => q.size));
  const shift =
    (median(tail.map((q) => q.y)) - median(head.map((q) => q.y))) /
    Math.max(size0, size1);
  const bySize =
    size1 / size0 >= MIN_SIZE_RATIO ? 1 : size0 / size1 >= MIN_SIZE_RATIO ? -1 : 0;
  const byShift = shift >= MIN_SHIFT ? 1 : shift <= -MIN_SHIFT ? -1 : 0;
  const sum = bySize + byShift;
  if (Math.abs(sum) < (p.length < FEW_POINTS ? 2 : 1)) return null;
  return sum > 0 ? 'toward' : 'away';
}

/** Xe chỉ có biển sau: đọc được biển nghĩa là xe đang đi xa camera. */
export function readsRearPlateOnly(vehicleType: string | null | undefined): boolean {
  return /moto|bicycle/i.test(vehicleType ?? '');
}

/**
 * Camera cổng thấy xe đi cả hai chiều. `ivss.channel_direction_map` của nó cho biết camera nhìn
 * về đâu: 'leave' = ra ngoài trường, 'enter' = vào trong. Xe đi xa là đi theo hướng nhìn đó.
 */
export function gateDirectionOf(
  facing: string | undefined,
  heading: VehicleHeading | null,
): 'enter' | 'leave' | 'seen' {
  if (!heading || (facing !== 'enter' && facing !== 'leave')) return 'seen';
  if (heading === 'away') return facing;
  return facing === 'enter' ? 'leave' : 'enter';
}
