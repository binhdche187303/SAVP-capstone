import { base32Decode, base32Encode, totpCode, verifyTotp, currentStep, otpauthUrl } from './totp.util';

describe('totp.util (ISO F15)', () => {
  // RFC 6238 phụ lục B, SHA1, khoá "12345678901234567890"
  const secret = base32Encode(Buffer.from('12345678901234567890'));
  it.each([
    [59, '287082'],
    [1111111109, '081804'],
    [1234567890, '005924'],
    [2000000000, '279037'],
  ])('vector RFC 6238 t=%s → %s', (t, code) => {
    expect(totpCode(secret, Math.floor(t / 30))).toBe(code);
  });

  it('base32 hai chiều', () => {
    const b = Buffer.from('xin chào');
    expect(base32Decode(base32Encode(b)).equals(b)).toBe(true);
  });

  it('chấp nhận lệch ±1 bước, chặn dùng lại mã cũ', () => {
    const now = 1_700_000_000_000;
    const step = currentStep(now);
    expect(verifyTotp(secret, totpCode(secret, step - 1), { nowMs: now })).toBe(step - 1);
    expect(verifyTotp(secret, totpCode(secret, step - 2), { nowMs: now })).toBeNull();
    expect(verifyTotp(secret, totpCode(secret, step), { nowMs: now, lastUsedStep: step })).toBeNull();
    expect(verifyTotp(secret, 'abc123', { nowMs: now })).toBeNull();
  });

  it('otpauth URL', () => {
    expect(otpauthUrl('VISMA IVA', 'a@b.vn', 'ABC')).toBe(
      'otpauth://totp/VISMA%20IVA%3Aa%40b.vn?secret=ABC&issuer=VISMA+IVA&algorithm=SHA1&digits=6&period=30',
    );
  });
});
