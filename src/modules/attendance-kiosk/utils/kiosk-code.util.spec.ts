import { generateLinkToken } from '../../meeting-live/utils/live-secret.util.js';
import { generateKioskCode, normalizeKioskCode } from './kiosk-code.util.js';

describe('mã link máy điểm danh', () => {
  it('8 ký tự, không có ký tự dễ nhầm khi gõ tay, không trùng nhau', () => {
    const codes = Array.from({ length: 2000 }, generateKioskCode);
    for (const code of codes) expect(code).toMatch(/^[a-hjkmnp-z2-9]{8}$/);
    expect(new Set(codes).size).toBe(codes.length);
  });

  it('gõ chữ hoa vẫn đúng mã', () => {
    const code = generateKioskCode();
    expect(normalizeKioskCode(code.toUpperCase())).toBe(code);
  });

  it('link dài đã phát trước đây giữ nguyên hoa thường', () => {
    const old = generateLinkToken();
    expect(normalizeKioskCode(old)).toBe(old);
  });
});
