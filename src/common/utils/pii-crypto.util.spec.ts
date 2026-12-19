import { decryptPii, hashPii, isMaskedIdNumber, maskIdNumber, protectIdNumber } from './pii-crypto.util';

describe('pii-crypto (ISO F13)', () => {
  const old = process.env.PII_ENCRYPTION_KEY;
  beforeEach(() => { process.env.PII_ENCRYPTION_KEY = 'k'.repeat(40); });
  afterAll(() => { process.env.PII_ENCRYPTION_KEY = old; });

  it('mã hoá được giải mã lại, băm ổn định, giữ 4 số cuối', () => {
    const a = protectIdNumber(' 0790 9900 1234 ')!;
    const b = protectIdNumber('079099001234')!;
    expect(decryptPii(a.enc)).toBe('079099001234');
    expect(a.enc).not.toBe(b.enc);
    expect(a.hash).toBe(b.hash);
    expect(a.last4).toBe('1234');
    expect(a.enc).not.toContain('079099001234');
  });

  it('khoá khác → băm khác', () => {
    const h1 = hashPii('079099001234');
    process.env.PII_ENCRYPTION_KEY = 'z'.repeat(40);
    expect(hashPii('079099001234')).not.toBe(h1);
  });

  it('che số và bỏ qua giá trị đã che', () => {
    expect(maskIdNumber('1234')).toBe('********1234');
    expect(isMaskedIdNumber('********1234')).toBe(true);
    expect(protectIdNumber('********1234')).toBeNull();
  });

  it('thiếu khoá thì báo lỗi, không trả dạng rõ', () => {
    delete process.env.PII_ENCRYPTION_KEY;
    expect(() => protectIdNumber('079099001234')).toThrow('PII_ENCRYPTION_KEY');
  });
});
