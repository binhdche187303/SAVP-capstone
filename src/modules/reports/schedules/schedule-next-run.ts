// Lịch gửi báo cáo (spec RPT-CENTER-BE-001 §6.2, BR-S2/S4/S7). Chép từ FE `scheduleNextRun.js`.
// Giờ theo Asia/Ho_Chi_Minh = UTC+7 cố định, tự tính bằng UTC để kết quả không phụ thuộc múi giờ máy chủ (production chạy UTC).

export type ScheduleFrequency = 'daily' | 'weekly' | 'monthly' | 'quarterly' | 'semiannual' | 'yearly';
export type SchedulePeriod =
  | 'yesterday' | 'last_week' | 'last_month' | 'month_to_date' | 'last_quarter'
  | 'last_semester' | 'semester_to_date' | 'last_school_year' | 'school_year_to_date';

/** Tháng gửi (1–12) của tần suất quý / học kỳ. */
export const QUARTERLY_MONTHS = [1, 4, 7, 10];
export const SEMIANNUAL_MONTHS = [2, 8];

export interface NextRunSchedule {
  enabled: boolean;
  frequency: ScheduleFrequency | string;
  /** "HH:mm" giờ Việt Nam. */
  time: string;
  /** 0 = Chủ nhật … 6 = thứ Bảy (tần suất tuần). */
  dayOfWeek?: number | null;
  /** 1–28 hoặc 'last' (tần suất tháng / quý / học kỳ / năm). */
  dayOfMonth?: number | 'last' | null;
  /** 1–12 (tần suất năm). */
  monthOfYear?: number | null;
}

const VN_OFFSET_MS = 7 * 60 * 60 * 1000;

// Date mà các getter getUTC* đọc ra đúng giờ treo tường Việt Nam.
const toVn = (date: Date): Date => new Date(date.getTime() + VN_OFFSET_MS);
// Thời điểm thật ứng với giờ treo tường Việt Nam (ngày/tháng tràn được tự chuẩn hoá).
const fromVn = (y: number, m: number, d: number, hh = 0, mm = 0): Date => new Date(Date.UTC(y, m, d, hh, mm) - VN_OFFSET_MS);
const lastDayOfMonth = (y: number, m: number): number => new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
const pad = (n: number): string => String(n).padStart(2, '0');
const ymd = (d: Date): string => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;

export function computeNextRun(schedule: NextRunSchedule, now: Date = new Date()): Date | null {
  if (!schedule?.enabled) return null;
  const [hh, mm] = schedule.time.split(':').map(Number);
  const vn = toVn(now);
  const y = vn.getUTCFullYear();
  const m = vn.getUTCMonth();
  const d = vn.getUTCDate();

  if (schedule.frequency === 'daily') {
    const today = fromVn(y, m, d, hh, mm);
    return today > now ? today : fromVn(y, m, d + 1, hh, mm);
  }
  if (schedule.frequency === 'weekly') {
    for (let i = 0; i <= 7; i += 1) {
      const candidate = fromVn(y, m, d + i, hh, mm);
      if (toVn(candidate).getUTCDay() === schedule.dayOfWeek && candidate > now) return candidate;
    }
  }
  if (schedule.frequency === 'monthly') {
    for (let i = 0; i <= 2; i += 1) {
      const first = new Date(Date.UTC(y, m + i, 1));
      const yy = first.getUTCFullYear();
      const mo = first.getUTCMonth();
      const day = schedule.dayOfMonth === 'last' ? lastDayOfMonth(yy, mo) : (schedule.dayOfMonth as number);
      const candidate = fromVn(yy, mo, day, hh, mm);
      if (candidate > now) return candidate;
    }
  }
  const months =
    schedule.frequency === 'quarterly' ? QUARTERLY_MONTHS
      : schedule.frequency === 'semiannual' ? SEMIANNUAL_MONTHS
        : schedule.frequency === 'yearly' ? [schedule.monthOfYear ?? 9]
          : null;
  if (months) {
    for (let i = 0; i <= 24; i += 1) {
      const first = new Date(Date.UTC(y, m + i, 1));
      const yy = first.getUTCFullYear();
      const mo = first.getUTCMonth();
      if (!months.includes(mo + 1)) continue;
      const day = schedule.dayOfMonth === 'last' ? lastDayOfMonth(yy, mo) : ((schedule.dayOfMonth as number) || 1);
      const candidate = fromVn(yy, mo, day, hh, mm);
      if (candidate > now) return candidate;
    }
  }
  throw new Error(`Tần suất không hợp lệ: ${schedule.frequency}`);
}

/** Kỳ dữ liệu (YYYY-MM-DD, giờ Việt Nam) của một lần chạy tại thời điểm `now`. */
export function resolvePeriod(period: SchedulePeriod | string, now: Date = new Date()): { from: string; to: string } {
  const vn = toVn(now);
  const y = vn.getUTCFullYear();
  const m = vn.getUTCMonth();
  const d = vn.getUTCDate();
  const at = (yy: number, mo: number, dd: number): Date => new Date(Date.UTC(yy, mo, dd));

  if (period === 'yesterday') {
    const day = ymd(at(y, m, d - 1));
    return { from: day, to: day };
  }
  if (period === 'last_week') {
    const sinceMonday = (vn.getUTCDay() + 6) % 7;
    return { from: ymd(at(y, m, d - sinceMonday - 7)), to: ymd(at(y, m, d - sinceMonday - 1)) };
  }
  if (period === 'last_month') {
    return { from: ymd(at(y, m - 1, 1)), to: ymd(at(y, m, 0)) };
  }
  const yesterday = ymd(at(y, m, d - 1));
  if (period === 'month_to_date') {
    // Ngày 1 chạy → chưa có ngày nào của tháng này: lấy cả tháng trước.
    return d === 1 ? { from: ymd(at(y, m - 1, 1)), to: yesterday } : { from: ymd(at(y, m, 1)), to: yesterday };
  }
  if (period === 'last_quarter') {
    const q = Math.floor(m / 3);
    return { from: ymd(at(y, q * 3 - 3, 1)), to: ymd(at(y, q * 3, 0)) };
  }
  // Lịch mặc định khi chưa có học kỳ đồng bộ: năm học 01/09 → 31/08; HK1 09–01, HK2 02–08.
  const syStart = m >= 8 ? y : y - 1;
  if (period === 'school_year_to_date') return { from: ymd(at(syStart, 8, 1)), to: yesterday };
  if (period === 'last_school_year') return { from: ymd(at(syStart - 1, 8, 1)), to: ymd(at(syStart, 7, 31)) };
  const inHk1 = m >= 8 || m === 0;
  if (period === 'semester_to_date') return { from: ymd(inHk1 ? at(syStart, 8, 1) : at(y, 1, 1)), to: yesterday };
  if (period === 'last_semester') {
    return inHk1
      ? { from: ymd(at(syStart, 1, 1)), to: ymd(at(syStart, 7, 31)) }
      : { from: ymd(at(y - 1, 8, 1)), to: ymd(at(y, 0, 31)) };
  }
  throw new Error(`Kỳ dữ liệu không hợp lệ: ${period}`);
}

type Query = (sql: string, params?: unknown[]) => Promise<any[]>;

/**
 * Như `resolvePeriod`, nhưng kỳ học kỳ / năm học lấy theo bảng `semesters` (đồng bộ từ UEL) nếu có;
 * không có dữ liệu thì dùng lịch mặc định của `resolvePeriod`.
 */
export async function resolvePeriodWithCalendar(
  query: Query,
  period: SchedulePeriod | string,
  now: Date = new Date(),
): Promise<{ from: string; to: string }> {
  const fallback = resolvePeriod(period, now);
  if (!['last_semester', 'semester_to_date', 'last_school_year', 'school_year_to_date'].includes(period)) return fallback;
  const today = ymd(toVn(now));
  const yesterday = ymd(new Date(Date.UTC(toVn(now).getUTCFullYear(), toVn(now).getUTCMonth(), toVn(now).getUTCDate() - 1)));
  try {
    if (period === 'last_semester') {
      const rows = await query(
        `SELECT start_date::text AS s, end_date::text AS e FROM semesters
          WHERE deleted_at IS NULL AND end_date < $1::date AND start_date IS NOT NULL
          ORDER BY end_date DESC LIMIT 1`,
        [today],
      );
      return rows[0] ? { from: rows[0].s, to: rows[0].e } : fallback;
    }
    if (period === 'semester_to_date') {
      const rows = await query(
        `SELECT start_date::text AS s FROM semesters
          WHERE deleted_at IS NULL AND start_date < $1::date AND end_date >= $1::date
          ORDER BY start_date DESC LIMIT 1`,
        [today],
      );
      return rows[0] ? { from: rows[0].s, to: yesterday } : fallback;
    }
    // Năm học: gom các học kỳ cùng academic_year.
    const current = await query(
      `SELECT academic_year FROM semesters
        WHERE deleted_at IS NULL AND academic_year IS NOT NULL AND start_date <= $1::date
        ORDER BY start_date DESC LIMIT 1`,
      [today],
    );
    if (!current[0]) return fallback;
    if (period === 'school_year_to_date') {
      const rows = await query(
        `SELECT MIN(start_date)::text AS s FROM semesters WHERE deleted_at IS NULL AND academic_year = $1`,
        [current[0].academic_year],
      );
      return rows[0]?.s ? { from: rows[0].s, to: yesterday } : fallback;
    }
    const rows = await query(
      `SELECT academic_year, MIN(start_date)::text AS s, MAX(end_date)::text AS e FROM semesters
        WHERE deleted_at IS NULL AND academic_year IS NOT NULL AND academic_year <> $1 AND start_date < $2::date
        GROUP BY academic_year ORDER BY MIN(start_date) DESC LIMIT 1`,
      [current[0].academic_year, today],
    );
    return rows[0]?.s && rows[0]?.e ? { from: rows[0].s, to: rows[0].e } : fallback;
  } catch {
    return fallback;
  }
}
