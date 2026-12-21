/**
 * Hàm thuần chuyển dữ liệu API UEL → giá trị cột SAVP. Không đụng DB để dễ test.
 */

/** Chuỗi rỗng / khoảng trắng → null. */
export function clean(v: string | null | undefined): string | null {
  if (v === null || v === undefined) return null;
  const t = String(v).trim();
  return t ? t : null;
}

export function fullNameOf(
  ho: string | null,
  ten: string | null,
  fallback: string,
): string {
  const name = [clean(ho), clean(ten)].filter(Boolean).join(' ');
  return name || fallback;
}

/** Email hợp lệ thì dùng (lowercase), không thì sinh email nội bộ theo mã để giữ ràng buộc NOT NULL + unique. */
export function emailOf(email: string | null, code: string): string {
  const e = clean(email)?.toLowerCase() ?? null;
  if (e && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) return e;
  return `${code.toLowerCase()}@no-email.uel.local`;
}

export function usernameOf(code: string): string {
  return code.trim().toLowerCase();
}

const fold = (v: string | null | undefined): string =>
  (clean(v) ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .replace(/\s+/g, ' ');

/**
 * Role cán bộ. Dữ liệu thật: `loai` chỉ có "TG" (thỉnh giảng) / "CH" (cơ hữu) ⇒
 * - TG → TEACHER (thỉnh giảng = người dạy).
 * - CH: UEL đã bổ sung `loai_nhan_su` ("Giảng viên", "Giảng viên kiêm VCQL", "Chuyên viên"…) ⇒
 *   "Giảng viên…" (trừ hưu trí) → TEACHER; còn lại → EMPLOYEE. TEACHER vẫn được thêm khi có tên
 *   trong thời khóa biểu (lớp HP / buổi học, theo mã GV).
 * - Vẫn nhận từ khóa "giảng viên"/"GV" nếu UEL đổi giá trị `loai`.
 */
export function staffRoleOf(
  loai: string | null,
  loaiNhanSu?: string | null,
): 'TEACHER' | 'EMPLOYEE' {
  const l = fold(loai);
  if (l === 'tg' || /giang vien|^gv\b|lecturer|teacher/.test(l)) return 'TEACHER';
  const t = fold(loaiNhanSu);
  return /^giang vien\b/.test(t) && !/huu tri/.test(t) ? 'TEACHER' : 'EMPLOYEE';
}

/** `loai_nhan_su` = "Nhân viên Bảo vệ" ⇒ thêm role GUARD (màn hình bảo vệ). */
export function isGuardStaffType(loaiNhanSu: string | null | undefined): boolean {
  return /^nhan vien bao ve\b/.test(fold(loaiNhanSu));
}

/**
 * `chuc_vu` (ds_nhansu) là trưởng đơn vị ⇒ người này quản lý đơn vị `ma_phong_ban` của mình
 * (departments.manager_user_id → role MANAGER, xem báo cáo cả đơn vị + đơn vị con). Cấp phó không tính.
 */
export function isUnitHeadTitle(chucVu: string | null | undefined): boolean {
  const t = fold(chucVu);
  if (!t || /^pho\b/.test(t)) return false;
  return /^(truong (phong|khoa|ban|bo mon|bo phan|tram|trung tam)|giam doc|vien truong|chanh van phong)\b/.test(t);
}

/**
 * Người đang phụ trách đơn vị khi khuyết trưởng: "Quyền Trưởng Bộ môn…", "Phó Trưởng phòng phụ trách",
 * "Phó Trưởng khoa phụ trách"… (dữ liệu thật 12/2026: 7 người). Chỉ dùng khi đơn vị không có trưởng chính thức.
 */
export function isActingUnitHeadTitle(chucVu: string | null | undefined): boolean {
  const t = fold(chucVu);
  if (!t) return false;
  const unit = '(phong|khoa|ban|bo mon|bo phan|tram|trung tam|vien|giam doc|vien truong)';
  return (
    new RegExp(`^quyen (truong ${unit}|giam doc|vien truong)\\b`).test(t) ||
    (/^pho (truong|giam doc|vien truong)\b/.test(t) && /\bphu trach\b/.test(t))
  );
}

/**
 * Chức danh Ban Giám hiệu / Đảng ủy (users.leadership_title) theo `chuc_vu` ds_nhansu.
 * Dữ liệu thật 12/2026: "Hiệu trưởng", "Phó Hiệu trưởng", "Bí thư Đảng ủy". Bí thư / Phó Bí thư
 * Đoàn Thanh niên không thuộc BGH ⇒ null.
 */
export function leadershipTitleOf(
  chucVu: string | null | undefined,
): 'HIEU_TRUONG' | 'PHO_HIEU_TRUONG' | 'BI_THU' | 'PHO_BI_THU' | null {
  const t = fold(chucVu);
  if (!t) return null;
  if (/^(quyen |q\. ?)?hieu truong\b/.test(t)) return 'HIEU_TRUONG';
  if (/^pho hieu truong\b/.test(t)) return 'PHO_HIEU_TRUONG';
  if (/^bi thu dang uy\b/.test(t)) return 'BI_THU';
  if (/^pho bi thu dang uy\b/.test(t)) return 'PHO_BI_THU';
  return null;
}

/**
 * Hạng chức vụ khi chọn trưởng của đơn vị `ma_phong_ban` (số nhỏ = ưu tiên; null = không phải trưởng).
 * Dữ liệu thật 12/2026: Trưởng bộ môn / Giám đốc Trung tâm "thuộc Khoa" mang ma_phong_ban của KHOA,
 * nên không được coi ngang Trưởng khoa (trước đây Khoa có cả 2 ⇒ "nhiều trưởng" ⇒ bỏ qua; Khoa
 * vắng trưởng khoa ⇒ trưởng bộ môn thành trưởng cả Khoa).
 *  1 = trưởng chính thức của đơn vị (Trưởng phòng/khoa/ban, Giám đốc, Viện trưởng, Chánh VP…)
 *  2 = phụ trách đơn vị khi khuyết trưởng (Quyền trưởng, Phó … phụ trách)
 *  3 = trưởng đơn vị con (bộ môn, "… thuộc Khoa") — chỉ làm trưởng khi bản thân đơn vị là bộ môn/trung tâm
 *  4 = phụ trách đơn vị con
 */
export function unitHeadRank(chucVu: string | null | undefined): 1 | 2 | 3 | 4 | null {
  const t = fold(chucVu);
  if (!t) return null;
  const sub = /\bbo mon\b|\bthuoc khoa\b/.test(t);
  if (isUnitHeadTitle(chucVu)) return sub ? 3 : 1;
  if (isActingUnitHeadTitle(chucVu)) return sub ? 4 : 2;
  return null;
}

/** Đơn vị là bộ môn / trung tâm (đơn vị con) — nhận trưởng hạng 3–4. */
export function isSubUnitName(name: string | null | undefined): boolean {
  return /^(bo mon|trung tam)\b/.test(fold(name));
}

/** Số học kỳ từ hoc_ky UEL: "HK01" / "hk1" / "1" → 1. Không nhận dạng được → null. */
function semesterNoOf(hocKy: string): number | null {
  const m = /^(?:hk)?\s*0*(\d{1,2})$/i.exec(hocKy.trim());
  return m ? Number(m[1]) : null;
}

/**
 * Mã học kỳ SAVP từ nam_hoc + hoc_ky, chuẩn hóa về HKnn:
 * "2025-2026" + "HK01" | "1" → "2025-2026_HK01" (không lặp "HKHK").
 */
export function semesterCodeOf(namHoc: string, hocKy: string): string {
  const no = semesterNoOf(hocKy);
  const part =
    no !== null
      ? `HK${String(no).padStart(2, '0')}`
      : hocKy.trim().toUpperCase();
  return `${namHoc.trim()}_${part}`;
}

/** Tên hiển thị học kỳ, vd "Học kỳ 1 năm học 2025-2026". */
export function semesterNameOf(namHoc: string, hocKy: string): string {
  const no = semesterNoOf(hocKy);
  return `Học kỳ ${no ?? hocKy.trim()} năm học ${namHoc.trim()}`;
}

/**
 * Chuẩn hóa ngày về yyyy-MM-dd. Chấp nhận yyyy-MM-dd, ISO date-time, dd/MM/yyyy.
 * Trả null nếu không nhận dạng được.
 */
export function toIsoDate(v: string | null): string | null {
  const s = clean(v);
  if (!s) return null;
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(s);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return null;
}

/**
 * Ngày gửi lên API TKB UEL: bắt buộc dd/MM/yyyy (vd 11/11/2026). Gửi yyyy-MM-dd thì UEL trả rỗng
 * hoặc 502 Source.Error. Nhận yyyy-MM-dd / dd/MM/yyyy; trả nguyên chuỗi nếu không nhận dạng được.
 */
export function toUelDate(v: string): string {
  const iso = toIsoDate(v);
  if (!iso) return v;
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}

export interface PeriodTime {
  startTime: string; // HH:mm[:ss]
  endTime: string;
}

/**
 * Giờ bắt đầu/kết thúc buổi học (giờ VN, +07:00) từ tiết bắt đầu + số tiết.
 * Null khi thiếu dữ liệu hoặc bảng study_periods chưa có tiết tương ứng.
 */
export function sessionTimesOf(
  isoDate: string,
  tietBatDau: number | null,
  soTiet: number | null,
  periods: ReadonlyMap<number, PeriodTime>,
): { start: string; end: string } | null {
  if (!tietBatDau || !soTiet || tietBatDau < 1 || soTiet < 1) return null;
  const first = periods.get(tietBatDau);
  const last = periods.get(tietBatDau + soTiet - 1);
  if (!first || !last) return null;
  const hhmmss = (t: string) => (t.length === 5 ? `${t}:00` : t.slice(0, 8));
  return {
    start: `${isoDate}T${hhmmss(first.startTime)}+07:00`,
    end: `${isoDate}T${hhmmss(last.endTime)}+07:00`,
  };
}

/** "7:00" / "07:00" / "07:00:00" → "07:00:00"; sai định dạng → null. */
function clockOf(v: string | null | undefined): string | null {
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(clean(v) ?? '');
  if (!m) return null;
  const [h, mi, s] = [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)];
  if (h > 23 || mi > 59 || s > 59) return null;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(h)}:${p(mi)}:${p(s)}`;
}

/**
 * Giờ buổi học (+07:00) từ gio_bat_dau / gio_ket_thuc API trả kèm (vd "07:00" → "11:00").
 * Null khi thiếu / sai định dạng / kết thúc không sau bắt đầu ⇒ dùng bảng tiết thay thế.
 */
export function sessionTimesFromClock(
  isoDate: string,
  gioBatDau: string | null | undefined,
  gioKetThuc: string | null | undefined,
): { start: string; end: string } | null {
  const a = clockOf(gioBatDau);
  const b = clockOf(gioKetThuc);
  if (!a || !b || b <= a) return null;
  return { start: `${isoDate}T${a}+07:00`, end: `${isoDate}T${b}+07:00` };
}

/** Thời lượng 1 tiết UEL (phút) khi chưa có buổi cùng tiết để suy ra. */
export const UEL_PERIOD_MINUTES = 50;

/**
 * Giờ buổi học khi API chỉ có giờ bắt đầu đúng (giờ kết thúc thiếu / sớm hơn bắt đầu — UEL
 * trả 17:45→17:35 cho buổi tối 1 tiết). Kết thúc = bắt đầu + thời lượng học được từ các buổi
 * cùng "tiết bắt đầu|số tiết" (`learned`, phút), không có thì số tiết × 50 phút.
 * Null khi thiếu dữ liệu hoặc vượt quá nửa đêm.
 */
export function sessionTimesFromStart(
  isoDate: string,
  gioBatDau: string | null | undefined,
  tietBatDau: number | null,
  soTiet: number | null,
  learned: ReadonlyMap<string, number>,
): { start: string; end: string } | null {
  const a = clockOf(gioBatDau);
  if (!a || !soTiet || soTiet < 1) return null;
  const minutes =
    learned.get(`${tietBatDau}|${soTiet}`) ?? soTiet * UEL_PERIOD_MINUTES;
  const [h, m, s] = a.split(':').map(Number);
  const endMin = h * 60 + m + minutes;
  if (endMin >= 24 * 60) return null;
  const p = (n: number) => String(n).padStart(2, '0');
  const b = `${p(Math.floor(endMin / 60))}:${p(endMin % 60)}:${p(s)}`;
  return { start: `${isoDate}T${a}+07:00`, end: `${isoDate}T${b}+07:00` };
}

/** Họ tên để so khớp: NFC, chữ thường, gộp khoảng trắng. */
export function personNameKey(s: string | null | undefined): string {
  return (s ?? '').normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim();
}

/** Học hàm/học vị đứng đầu tên GV ở tkb_ds_lophp ("TS.", "PGS.TS.", "ThS.", "GS. TSKH."…). */
const ACADEMIC_TITLE = /^(?:(?:gs|pgs|tskh|ts|ths|ncs|cn|ks|ls|bs)\.\s*)+/;

/**
 * tkb_ds_lophp.giang_vien là họ tên kèm học vị (vd "TS. Lê Thanh Hòa"), có thể nhiều GV
 * cách nhau dấu phẩy/chấm phẩy ⇒ danh sách tên đã chuẩn hóa (personNameKey), bỏ học vị.
 */
export function lecturerNamesOf(v: string | null | undefined): string[] {
  return String(v ?? '')
    .split(/[,;]/)
    .map((s) => personNameKey(s).replace(ACADEMIC_TITLE, '').trim())
    .filter(Boolean);
}

/** Danh sách mã nhập tay: tách dấu phẩy/khoảng trắng/xuống dòng, bỏ trùng, giữ thứ tự. */
export function codeListOf(
  v: readonly string[] | string | null | undefined,
): string[] {
  const parts = Array.isArray(v) ? v : String(v ?? '').split(/[\s,;]+/);
  const out: string[] = [];
  for (const p of parts) {
    const c = clean(p);
    if (c && !out.includes(c)) out.push(c);
  }
  return out;
}

/** Liệt kê các ngày yyyy-MM-dd trong [from, to]. */
export function eachDate(from: string, to: string): string[] {
  const out: string[] = [];
  const d = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  while (d <= end) {
    out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

/** Tên phòng duy nhất (rooms.room_name unique): kèm cơ sở khi có. */
export function roomNameOf(
  tenPhong: string | null,
  maPhong: string,
  tenCoSo: string | null,
): string {
  const base = clean(tenPhong) ?? maPhong;
  const cs = clean(tenCoSo);
  return cs ? `${base} - ${cs}` : base;
}

/**
 * Khóa (2 chữ số) suy từ mã lớp SV:
 * - 1 chữ cái + 2 số: "K22406" → 22, "C22603BT" → 22, "k19405T" → 19, "B17501.DKH" → 17.
 * - Có năm 4 số: "IE2026" → 26, "TDSVUEB2024" → 24, "BSKTSDH2019" → 19.
 * - Không suy được ("BCU IB04", "MCL K1") → null.
 */
export function cohortOfClass(maLop: string | null): number | null {
  const c = clean(maLop);
  if (!c) return null;
  const short = /^[A-Za-z](\d{2})/.exec(c);
  if (short) return Number(short[1]);
  const year = /(?:^|\D)20(\d{2})(?!\d{2})/.exec(c);
  return year ? Number(year[1]) : null;
}

/** Lớp có thuộc khóa cần đồng bộ không. Không suy được khóa ⇒ giữ (tránh bỏ sót SV đang học). */
export function isCohortInScope(
  maLop: string | null,
  minCohort: number,
): boolean {
  const k = cohortOfClass(maLop);
  return k === null || k >= minCohort;
}
