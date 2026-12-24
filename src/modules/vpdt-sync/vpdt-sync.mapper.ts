import { VPDT_HOST_PREFIX } from '../../common/utils/vpdt-host.util.js';
import type { VpdtRawEvent, VpdtRawUser } from './vpdt-api.client.js';

/** Lịch VPĐT đã chuẩn hoá, sẵn sàng upsert vào `meetings`. */
export interface VpdtMappedEvent {
  eventId: string;
  title: string;
  calendarType: 'SCHOOL_LEADERSHIP' | 'SCHOOL_OTHER';
  startTime: Date;
  endTime: Date;
  /** EndDate thiếu/≤ StartDate ⇒ đã tự đặt start + 2h. */
  endTimeFixed: boolean;
  location: string | null;
  /** Khoá so khớp phòng SAVP (xem roomKeyOf). */
  roomKey: string | null;
  attendeeComposition: string | null;
  attendeeScope: 'LIST' | 'ALL' | 'NONE';
  /** Mã CB (UserName) duy nhất, giữ thứ tự. */
  staffCodes: string[];
  /** Mã CB của thư ký; [] = chưa gắn, null = API không trả trường này. */
  secretaryCodes: string[] | null;
  /** Tên người chủ trì (Organizer) đã squash. */
  organizerName: string | null;
  cancelled: boolean;
  updatedAt: Date | null;
}

export const DEFAULT_DURATION_MS = 2 * 3600 * 1000;
const TITLE_MAX = 255;

/** Giờ VPĐT là giờ VN không kèm múi ("2026-11-30T08:00:00" / "2026-11-30 08:00:00.000"). */
export function parseVnDateTime(raw: string | null | undefined): Date | null {
  if (!raw) return null;
  const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(:\d{2}(?:\.\d+)?)?/.exec(raw.trim());
  if (!m) return null;
  const d = new Date(`${m[1]}T${m[2]}${m[3] ?? ':00'}+07:00`);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Bỏ khoảng trắng thừa (cả khoảng trắng giữa chữ). */
export function squash(s: string | null | undefined): string {
  return (s ?? '').replace(/\s+/g, ' ').trim();
}

/** "LỊCH LÃNH ĐẠO" → SCHOOL_LEADERSHIP; còn lại ("HOẠT ĐỘNG KHÁC"…) → SCHOOL_OTHER. */
export function calendarTypeOf(groupCode: string | null): VpdtMappedEvent['calendarType'] {
  const g = squash(groupCode).toUpperCase().normalize('NFC');
  return g.includes('LÃNH ĐẠO') ? 'SCHOOL_LEADERSHIP' : 'SCHOOL_OTHER';
}

/**
 * Khoá so khớp phòng: bỏ dấu, tiền tố "P." / "Phòng", dấu chấm, khoảng trắng; viết hoa.
 * "P. A107 " / "Phòng A.107" / "A.107" → "A107".
 */
export function roomKeyOf(name: string | null | undefined): string | null {
  const s = squash(name)
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/đ/gi, 'd')
    .toUpperCase()
    .replace(/^(PHONG|P)\s*\.?\s*/, '')
    .replace(/[\s.\-_]/g, '');
  return s || null;
}

function parseJsonArray<T>(raw: string | null | undefined): T[] {
  if (!raw || raw === 'NULL') return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? (v as T[]) : [];
  } catch {
    return [];
  }
}

export function staffCodesOf(usersRaw: string | null | undefined): string[] {
  const seen = new Set<string>();
  for (const u of parseJsonArray<VpdtRawUser>(usersRaw)) {
    const code = squash(u?.UserName);
    if (code) seen.add(code);
  }
  return [...seen];
}

/** `OrganizingUsers`: một mã CB, nhiều mã cách nhau bằng dấu phẩy, hoặc mảng như `Users`. */
export function secretaryCodesOf(raw: unknown): string[] | null {
  if (raw === undefined) return null;
  let items: unknown[];
  if (Array.isArray(raw)) items = raw;
  else if (typeof raw !== 'string' || raw === 'NULL') items = [];
  else if (/^\s*[[{]/.test(raw)) items = parseJsonArray<unknown>(raw);
  else items = raw.split(/[,;\s]+/);
  const codes = items.map((x) =>
    squash(typeof x === 'string' ? x : (x as VpdtRawUser | null)?.UserName),
  );
  return [...new Set(codes.filter(Boolean))];
}

export function mapVpdtEvent(e: VpdtRawEvent): VpdtMappedEvent | null {
  const start = parseVnDateTime(e.StartDate);
  if (!start || e.EventId == null) return null;
  const rawEnd = parseVnDateTime(e.EndDate);
  const endTimeFixed = !rawEnd || rawEnd.getTime() <= start.getTime();
  const end = endTimeFixed ? new Date(start.getTime() + DEFAULT_DURATION_MS) : rawEnd;

  const resources = parseJsonArray<{ ResourceName?: string }>(e.Resources);
  const resourceName = squash(resources.find((r) => squash(r?.ResourceName))?.ResourceName);
  const location = resourceName || squash(e.Location) || null;

  const composition = [
    squash(e.Organizer) && `${VPDT_HOST_PREFIX}${squash(e.Organizer)}`,
    squash(e.Participant) && `Thành phần: ${squash(e.Participant)}`,
    squash(e.SubParticipant) && `Mời thêm: ${squash(e.SubParticipant)}`,
  ]
    .filter(Boolean)
    .join('\n');

  const staffCodes = staffCodesOf(e.Users);
  const title = squash(e.Title) || `Lịch VPĐT #${e.EventId}`;

  return {
    eventId: String(e.EventId),
    title: title.length > TITLE_MAX ? `${title.slice(0, TITLE_MAX - 1)}…` : title,
    calendarType: calendarTypeOf(e.GroupCode),
    startTime: start,
    endTime: end,
    endTimeFixed,
    location,
    roomKey: roomKeyOf(location),
    attendeeComposition: composition || null,
    attendeeScope: staffCodes.length ? 'LIST' : 'NONE',
    staffCodes,
    secretaryCodes: secretaryCodesOf(e.OrganizingUsers),
    organizerName: squash(e.Organizer) || null,
    cancelled: e.IsCancelled === true,
    updatedAt: parseVnDateTime(e.UpdatedDate),
  };
}

/** Bỏ học hàm/học vị (GS, PGS.TS, ThS., NCS…) ở đầu tên; trả khoá so khớp lowercase NFC. */
export function organizerKeyOf(name: string | null | undefined): string | null {
  let s = squash(name).normalize('NFC');
  s = s.replace(/\s+[-–—]\s+.*$/u, '').trim(); // "… - Bí thư Chi bộ"
  s = s.replace(/^đồng\s+ch[íỉi]\s+/iu, '').trim(); // "Đồng chí/chỉ …"
  const re =/^(?:PGS|GS|TS|ThS|CN|NCS|KS)\.?(?:\s+|(?=\p{Lu}))/iu;
  while (re.test(s)) s = s.replace(re, '').trim();
  return s ? s.toLowerCase() : null;
}
