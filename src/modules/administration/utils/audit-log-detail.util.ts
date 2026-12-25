/**
 * Chuyển phần JSON của một dòng nhật ký (cũ / mới / kèm theo) thành dữ liệu đọc được cho màn chi tiết:
 * yêu cầu đã gọi, các trường thay đổi (trước → sau) và các thông tin kèm theo.
 */
type Json = Record<string, unknown>;

export interface AuditDetailField {
  key: string;
  value: unknown;
}
export interface AuditDetailChange {
  key: string;
  before: unknown;
  after: unknown;
}
export interface AuditDetailRequest {
  method: string | null;
  path: string | null;
  status: number | null;
  error: string | null;
}
export interface AuditDetailShape {
  request: AuditDetailRequest | null;
  changes: AuditDetailChange[];
  details: AuditDetailField[];
}

/** Giá trị không bao giờ trả ra màn hình, kể cả khi nơi ghi nhật ký lỡ lưu. */
const SECRET_KEY =
  /pass(?!ed)|otp|token|secret|credential|api_?key|private_?key|cookie|authorization|signature|cccd|id_?number|national_?id|base64/i;
export const MASKED = '••••••';

/** Khóa chỉ phục vụ kỹ thuật hoặc lặp lại thông tin đã có ở phần khác của màn chi tiết. */
const NOISE = new Set([
  'auto', 'seed', 'jti', 'timestamp', 'viewerUserId', 'actorId', 'actorUserId', 'adminId',
  'ipAddress', 'userAgent', 'requestId',
]);
const REQUEST_KEYS = ['method', 'path', 'status', 'error'] as const;
const WRAPPERS = new Set(['body', 'input', 'details', 'data', 'where']);
const MAX_ROWS = 80;
const MAX_DEPTH = 4;

const isObject = (v: unknown): v is Json =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const objectOrNull = (v: unknown): Json | null =>
  isObject(v) && Object.keys(v).length ? v : null;
const isEmpty = (v: unknown): boolean =>
  v === null || v === undefined || v === '' ||
  (Array.isArray(v) && v.length === 0) ||
  (isObject(v) && Object.keys(v).length === 0);

/** Trải phẳng: `{a: {b: 1}}` → `a.b`; mảng giá trị đơn giữ nguyên, mảng đối tượng đánh số. */
function flatten(source: Json, prefix = '', depth = 0): AuditDetailField[] {
  return Object.entries(source).flatMap(([name, value]) => {
    const key = prefix ? `${prefix}.${name}` : name;
    if (SECRET_KEY.test(name)) return isEmpty(value) ? [] : [{ key, value: MASKED }];
    if (depth < MAX_DEPTH && isObject(value) && Object.keys(value).length) {
      return flatten(value, key, depth + 1);
    }
    if (depth < MAX_DEPTH && Array.isArray(value) && value.some(isObject)) {
      return flatten(Object.fromEntries(value.map((v, i) => [String(i + 1), v])), key, depth + 1);
    }
    return [{ key, value: isObject(value) && depth >= MAX_DEPTH ? JSON.stringify(value) : value }];
  });
}

const withoutNoise = (source: Json): Json =>
  Object.fromEntries(Object.entries(source).filter(([k]) => !NOISE.has(k)));

/** Bỏ lớp bọc `body` / `input`… để người đọc thấy thẳng tên trường. */
function unwrap(source: Json): Json {
  const out: Json = {};
  for (const [k, v] of Object.entries(withoutNoise(source))) {
    if (WRAPPERS.has(k) && isObject(v)) Object.assign(out, unwrap(v));
    else out[k] = v;
  }
  return out;
}

function diff(before: Json, after: Json): AuditDetailChange[] {
  const old = new Map(flatten(before).map((f) => [f.key, f.value]));
  // Trường chỉ có ở bản cũ: nơi ghi thường lưu bản mới rút gọn, nên không kết luận là đã xóa.
  return flatten(after)
    .filter((f) => !(isEmpty(old.get(f.key)) && isEmpty(f.value)))
    .filter((f) => JSON.stringify(old.get(f.key) ?? null) !== JSON.stringify(f.value ?? null) || f.value === MASKED)
    .map((f) => ({ key: f.key, before: old.get(f.key) ?? null, after: f.value ?? null }));
}

export function shapeAuditDetail(row: {
  old_value_json: unknown;
  new_value_json: unknown;
  metadata_json: unknown;
}): AuditDetailShape {
  const meta = objectOrNull(row.metadata_json) ?? {};
  let before = objectOrNull(row.old_value_json);
  let after = objectOrNull(row.new_value_json);
  const rest = { ...meta };
  if (objectOrNull(meta.before) && objectOrNull(meta.after)) {
    before ??= meta.before as Json;
    after ??= meta.after as Json;
    delete rest.before;
    delete rest.after;
  }

  let changes: AuditDetailChange[] = [];
  let extra: Json = {};
  if (before && after) {
    changes = diff(withoutNoise(before), withoutNoise(after));
    // Cấu hình lưu theo khóa: giữ khóa lại để biết giá trị vừa đổi là của cấu hình nào.
    if (typeof after.key === 'string' && after.key === before.key) extra = { key: after.key };
  }
  else extra = unwrap(after ?? before ?? {});
  if ('oldValue' in rest && 'newValue' in rest) {
    changes.push(...diff({ value: rest.oldValue }, { value: rest.newValue }));
    delete rest.oldValue;
    delete rest.newValue;
  }

  const status = typeof meta.status === 'number' ? meta.status : null;
  const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const request =
    text(meta.path) || status !== null
      ? { method: text(meta.method), path: text(meta.path), status, error: text(meta.error) }
      : null;
  // Bốn khóa này chỉ thuộc về yêu cầu khi có đường dẫn / mã HTTP; còn lại là dữ liệu nghiệp vụ.
  if (request) REQUEST_KEYS.forEach((k) => delete rest[k]);

  const details = flatten({ ...extra, ...unwrap(rest) })
    .filter((f) => !isEmpty(f.value));
  return { request, changes: changes.slice(0, MAX_ROWS), details: details.slice(0, MAX_ROWS) };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);

const valuesOf = (shape: AuditDetailShape): unknown[] =>
  [...shape.details.map((d) => d.value), ...shape.changes.flatMap((c) => [c.before, c.after])]
    .flatMap((v) => (Array.isArray(v) ? v : [v]));

export const uuidsOf = (shape: AuditDetailShape): string[] => [
  ...new Set(valuesOf(shape).filter(isUuid).map((v) => v.toLowerCase())),
];

/** Thay mã bằng tên (người, phòng, quyền…); mã không tìm thấy giữ nguyên. */
export function nameUuids(shape: AuditDetailShape, names: Map<string, string>): AuditDetailShape {
  const one = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(one);
    return isUuid(v) ? (names.get(v.toLowerCase()) ?? v) : v;
  };
  return {
    request: shape.request,
    changes: shape.changes.map((c) => ({ key: c.key, before: one(c.before), after: one(c.after) })),
    details: shape.details.map((d) => ({ key: d.key, value: one(d.value) })),
  };
}

/** "Chrome 126 · Windows"; công cụ gọi máy (curl, node…) trả nguyên tên; không có thì null. */
export function describeUserAgent(ua: string | null | undefined): string | null {
  const s = ua?.trim();
  if (!s || s === 'scheduler-auto-complete') return null;
  if (!/^Mozilla\//.test(s)) return s.slice(0, 80);
  const version = (re: RegExp) => s.match(re)?.[1]?.split('.')[0];
  const browser = (
    [
      ['Zalo', /Zalo\D*(\d[\d.]*)?/i],
      ['Edge', /Edg(?:e|A|iOS)?\/([\d.]+)/],
      ['Opera', /OPR\/([\d.]+)/],
      ['Cốc Cốc', /coc_coc_browser\/([\d.]+)/],
      ['Firefox', /(?:Firefox|FxiOS)\/([\d.]+)/],
      ['Chrome', /(?:Chrome|CriOS)\/([\d.]+)/],
      ['Safari', /Version\/([\d.]+).*Safari/],
    ] as Array<[string, RegExp]>
  ).find(([, re]) => re.test(s));
  const os = /iPhone|iPod/.test(s) ? 'iPhone'
    : /iPad/.test(s) ? 'iPad'
    : /Android/.test(s) ? 'Android'
    : /Windows/.test(s) ? 'Windows'
    : /CrOS/.test(s) ? 'ChromeOS'
    : /Mac OS X|Macintosh/.test(s) ? 'macOS'
    : /Linux/.test(s) ? 'Linux' : null;
  const name = browser ? [browser[0], version(browser[1])].filter(Boolean).join(' ') : null;
  return [name, os].filter(Boolean).join(' · ') || s.slice(0, 80);
}
