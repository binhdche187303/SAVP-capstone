import {
  generateLinkPassword,
  generateLinkToken,
  hashLinkToken,
  LINK_TOKEN_REGEX,
} from './live-secret.util.js';

describe('live-secret.util', () => {
  it('1.000 chuỗi link không trùng và đúng dạng', () => {
    const tokens = Array.from({ length: 1000 }, generateLinkToken);
    expect(new Set(tokens).size).toBe(1000);
    expect(tokens.every((t) => LINK_TOKEN_REGEX.test(t))).toBe(true);
  });

  it('mật khẩu dạng K7mP-42xQ, không có ký tự dễ nhầm (0 O 1 l I)', () => {
    for (let i = 0; i < 500; i++) {
      expect(generateLinkPassword()).toMatch(
        /^[A-HJ-NP-Za-km-z2-9]{4}-[A-HJ-NP-Za-km-z2-9]{4}$/,
      );
    }
  });

  it('hash là SHA-256 của chuỗi link', () =>
    expect(hashLinkToken('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    ));
});
