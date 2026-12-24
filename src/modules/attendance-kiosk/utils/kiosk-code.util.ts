import { randomInt } from 'crypto';

/** Người đặt máy phải gõ tay mã này: chỉ chữ thường và số, bỏ các ký tự dễ nhầm 0 o 1 l i. */
const CHARS = 'abcdefghjkmnpqrstuvwxyz23456789';

/**
 * 31^8 (khoảng 850 tỷ) mã. Ngắn được vì mã hết tác dụng với máy khác ngay khi máy đầu tiên mở
 * nó: đoán trúng mã của máy đang dùng cũng không điểm danh được.
 */
const LENGTH = 8;

export const generateKioskCode = (): string =>
  Array.from({ length: LENGTH }, () =>
    CHARS.charAt(randomInt(CHARS.length)),
  ).join('');

/** Gõ hoa hay thường đều được. Link dài phát trước 24/12/2026 thì phân biệt hoa thường. */
export const normalizeKioskCode = (code: string): string =>
  code.length === LENGTH ? code.toLowerCase() : code;
