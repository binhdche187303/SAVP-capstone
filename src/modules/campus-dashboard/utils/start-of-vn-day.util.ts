const VN_OFFSET_MS = 7 * 3_600_000;
const DAY_MS = 86_400_000;

/** 0 giờ hôm nay theo giờ Việt Nam, không phụ thuộc múi giờ của máy chủ. */
export function startOfVnDay(now: Date): Date {
  const local = now.getTime() + VN_OFFSET_MS;
  return new Date(local - (local % DAY_MS) - VN_OFFSET_MS);
}
