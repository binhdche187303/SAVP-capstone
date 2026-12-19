import * as crypto from 'crypto';

/**
 * pii-crypto.util (ISO F13) — mã hoá dữ liệu định danh (số CCCD/hộ chiếu của khách).
 *
 * - Khoá riêng `PII_ENCRYPTION_KEY` (KHÔNG dùng chung khoá RTSP). Từ khoá gốc tách 2 khoá bằng HKDF:
 *   1 khoá AES-256-GCM để mã hoá, 1 khoá HMAC-SHA256 để băm tra cứu (tìm/kiểm trùng theo số CCCD).
 * - Mất khoá = không giải mã được số CCCD đã lưu → phải sao lưu khoá ngoài server.
 * - Không log plaintext/blob/key.
 */
const IV_LENGTH = 12;
const TAG_LENGTH = 16;

function rootKey(): Buffer {
  const raw = process.env.PII_ENCRYPTION_KEY;
  if (!raw || raw.length < 32) {
    throw new Error('PII_ENCRYPTION_KEY chưa cấu hình (tối thiểu 32 ký tự)');
  }
  return Buffer.from(raw, 'utf8');
}

function subKey(info: string): Buffer {
  return Buffer.from(crypto.hkdfSync('sha256', rootKey(), Buffer.alloc(0), info, 32));
}

/** Chuẩn hoá số giấy tờ trước khi băm/mã hoá: bỏ khoảng trắng, chữ in hoa. */
export function normalizeIdNumber(value: string): string {
  return value.replace(/\s+/g, '').toUpperCase();
}

export function encryptPii(plain: string): string {
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv('aes-256-gcm', subKey('savp-pii-enc'), iv);
  const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64');
}

export function decryptPii(blob: string): string {
  const buf = Buffer.from(blob, 'base64');
  if (buf.length < IV_LENGTH + TAG_LENGTH) throw new Error('Invalid encrypted blob');
  const decipher = crypto.createDecipheriv('aes-256-gcm', subKey('savp-pii-enc'), buf.subarray(0, IV_LENGTH));
  decipher.setAuthTag(buf.subarray(IV_LENGTH, IV_LENGTH + TAG_LENGTH));
  return Buffer.concat([decipher.update(buf.subarray(IV_LENGTH + TAG_LENGTH)), decipher.final()]).toString('utf8');
}

/** Băm tra cứu (HMAC, có khoá) — cùng số giấy tờ luôn ra cùng chuỗi, không đảo ngược được nếu không có khoá. */
export function hashPii(normalized: string): string {
  return crypto.createHmac('sha256', subKey('savp-pii-hash')).update(normalized, 'utf8').digest('hex');
}

/** Hiển thị: chỉ 4 ký tự cuối. */
export function maskIdNumber(last4: string | null | undefined): string | null {
  return last4 ? `********${last4}` : null;
}

/** Giá trị đã che (người dùng gửi lại nguyên ô đã điền sẵn) → coi như không đổi. */
export function isMaskedIdNumber(value: string | null | undefined): boolean {
  return !!value && value.includes('*');
}

export interface EncryptedIdNumber {
  enc: string;
  hash: string;
  last4: string;
}

export function protectIdNumber(value: string | null | undefined): EncryptedIdNumber | null {
  if (!value || isMaskedIdNumber(value)) return null;
  const n = normalizeIdNumber(value);
  if (!n) return null;
  return { enc: encryptPii(n), hash: hashPii(n), last4: n.slice(-4) };
}

// ── ISO F12: mã hoá file ảnh sinh trắc khi lưu (at-rest) ─────────────────────────────
/** Đầu file đã mã hoá: 8 byte nhận diện + iv(12) + tag(16) + ciphertext. */
const BLOB_MAGIC = Buffer.from('SAVPENC1', 'ascii');

/** Thư mục kho chứa ảnh sinh trắc — mọi file ghi vào đây được mã hoá. */
export const ENCRYPTED_STORAGE_PREFIXES = ['face-profiles/'];

export function isEncryptedStorageKey(storageKey: string): boolean {
  return ENCRYPTED_STORAGE_PREFIXES.some((p) => storageKey.startsWith(p));
}

export function hasPiiKey(): boolean {
  const raw = process.env.PII_ENCRYPTION_KEY;
  return !!raw && raw.length >= 32;
}

export function isEncryptedBlob(buf: Buffer): boolean {
  return buf.length >= BLOB_MAGIC.length + IV_LENGTH + TAG_LENGTH && buf.subarray(0, BLOB_MAGIC.length).equals(BLOB_MAGIC);
}

export function encryptBlob(plain: Buffer): Buffer {
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv('aes-256-gcm', subKey('savp-bio-file'), iv);
  const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([BLOB_MAGIC, iv, cipher.getAuthTag(), ciphertext]);
}

/** File chưa mã hoá (dữ liệu cũ) trả nguyên; file mã hoá thì giải mã (sai khoá / bị sửa → lỗi). */
export function decryptBlobIfNeeded(buf: Buffer): Buffer {
  if (!isEncryptedBlob(buf)) return buf;
  const o = BLOB_MAGIC.length;
  const decipher = crypto.createDecipheriv('aes-256-gcm', subKey('savp-bio-file'), buf.subarray(o, o + IV_LENGTH));
  decipher.setAuthTag(buf.subarray(o + IV_LENGTH, o + IV_LENGTH + TAG_LENGTH));
  return Buffer.concat([decipher.update(buf.subarray(o + IV_LENGTH + TAG_LENGTH)), decipher.final()]);
}
