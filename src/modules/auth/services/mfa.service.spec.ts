import { MfaService } from './mfa.service';
import { currentStep, totpCode } from '../utils/totp.util';

process.env.RTSP_CRED_KEY = process.env.RTSP_CRED_KEY || 'r'.repeat(40);

const setup = (opts: { enrolledSecretEnc?: string | null; enforced?: string } = {}) => {
  const store = new Map<string, string>();
  const redis = {
    setJsonWithTtl: jest.fn(async (k: string, v: unknown) => { store.set(k, JSON.stringify(v)); }),
    get: jest.fn(async (k: string) => store.get(k) ?? null),
    del: jest.fn(async (k: string) => { store.delete(k); }),
    ttl: jest.fn(async () => 200),
  };
  const query = jest.fn(async (sql: string) => {
    if (sql.startsWith('SELECT mfa_totp_secret_enc FROM users')) return [{ mfa_totp_secret_enc: opts.enrolledSecretEnc ?? null }];
    if (sql.startsWith('SELECT mfa_totp_secret_enc, mfa_last_step')) return [{ mfa_totp_secret_enc: opts.enrolledSecretEnc ?? null, mfa_last_step: null }];
    return [];
  });
  const svc = new MfaService({ query } as never, redis as never, { get: (k: string, d: unknown) => (k === 'MFA_ADMIN_ENFORCED' ? opts.enforced ?? d : d) } as never);
  return { svc, query, store };
};

describe('MfaService (ISO F15)', () => {
  it('chỉ bắt buộc với SYSTEM_ADMIN / BUSINESS_ADMIN, tắt được bằng env', () => {
    const { svc } = setup();
    expect(svc.isRequiredFor(['SYSTEM_ADMIN'])).toBe(true);
    expect(svc.isRequiredFor(['BUSINESS_ADMIN', 'EMPLOYEE'])).toBe(true);
    expect(svc.isRequiredFor(['EMPLOYEE', 'MANAGER'])).toBe(false);
    expect(setup({ enforced: 'false' }).svc.isRequiredFor(['SYSTEM_ADMIN'])).toBe(false);
  });

  it('chưa đăng ký: trả QR, mã đúng thì lưu khoá và cấp quyền', async () => {
    const { svc, query } = setup();
    const ch = await svc.createChallenge({ id: 'u1', email: 'a@uel.edu.vn' }, 'password');
    expect(ch.mfaRequired).toBe(true);
    expect(ch.setup?.otpauthUrl).toContain('otpauth://totp/');
    const code = totpCode(ch.setup!.secret, currentStep());
    await expect(svc.consumeChallenge(ch.mfaToken, code)).resolves.toEqual({ userId: 'u1', method: 'password' });
    expect(query.mock.calls.some(([s]) => String(s).includes('SET mfa_totp_secret_enc = $2'))).toBe(true);
    // token dùng 1 lần
    await expect(svc.consumeChallenge(ch.mfaToken, code)).rejects.toMatchObject({ response: { code: 'AUTH_MFA_CHALLENGE_INVALID' } });
  });

  it('sai mã: báo số lần còn lại, quá 5 lần thì huỷ', async () => {
    const { svc } = setup();
    const ch = await svc.createChallenge({ id: 'u1', email: 'a@uel.edu.vn' }, 'uel_sso');
    for (let i = 1; i <= 4; i++) {
      await expect(svc.consumeChallenge(ch.mfaToken, '000000')).rejects.toMatchObject({
        response: { code: 'AUTH_MFA_CODE_INVALID', details: { remainingAttempts: 5 - i } },
      });
    }
    await expect(svc.consumeChallenge(ch.mfaToken, '000000')).rejects.toMatchObject({ response: { code: 'AUTH_MFA_TOO_MANY_ATTEMPTS' } });
    await expect(svc.consumeChallenge(ch.mfaToken, '000000')).rejects.toMatchObject({ response: { code: 'AUTH_MFA_CHALLENGE_INVALID' } });
  });
});
