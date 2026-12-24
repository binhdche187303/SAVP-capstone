import { currentAuditIp } from '../../../common/utils/audit-request-context.js';
import { HttpException, HttpStatus, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomBytes } from 'crypto';
import { DataSource } from 'typeorm';
import { decryptSecret, encryptSecret } from '../../../common/utils/secret-crypto.util';
import { RedisService } from '../../redis/redis.service';
import { MfaChallengeData } from '../types/login.types';
import { generateTotpSecret, otpauthUrl, verifyTotp } from '../utils/totp.util';

/** Role bắt buộc xác thực 2 lớp (ISO F15 — tài khoản quản trị). */
export const MFA_REQUIRED_ROLES = ['SYSTEM_ADMIN', 'BUSINESS_ADMIN'];
const CHALLENGE_TTL_SECONDS = 300;
const MAX_ATTEMPTS = 5;

interface ChallengeState {
  userId: string;
  method: 'password' | 'uel_sso';
  /** Có khi người dùng chưa đăng ký: khoá mới (đã mã hoá) chờ xác nhận bằng mã đầu tiên. */
  setupSecretEnc?: string;
  attempts: number;
}

/**
 * ISO F15 — xác thực 2 lớp TOTP cho SYSTEM_ADMIN / BUSINESS_ADMIN.
 *
 * Sau khi đúng mật khẩu (hoặc SSO), tài khoản quản trị nhận `mfaToken` (5 phút, tối đa 5 lần nhập sai)
 * thay vì JWT; phải gửi mã 6 số từ app Authenticator qua POST /auth/mfa/verify mới được cấp phiên.
 * Chưa đăng ký → lần đăng nhập đó trả kèm mã QR để đăng ký luôn (mã đầu tiên đúng thì lưu khoá).
 * Khoá TOTP lưu mã hoá (AES-256-GCM, RTSP_CRED_KEY). Tắt bằng MFA_ADMIN_ENFORCED=false.
 */
@Injectable()
export class MfaService {
  private readonly logger = new Logger(MfaService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly redis: RedisService,
    private readonly config: ConfigService,
  ) {}

  isRequiredFor(roles: string[]): boolean {
    const enforced = String(this.config.get('MFA_ADMIN_ENFORCED', 'true')) !== 'false';
    return enforced && roles.some((r) => MFA_REQUIRED_ROLES.includes(r));
  }

  async createChallenge(
    user: { id: string; email: string },
    method: 'password' | 'uel_sso',
  ): Promise<MfaChallengeData> {
    const [row]: Array<{ mfa_totp_secret_enc: string | null }> = await this.dataSource.query(
      `SELECT mfa_totp_secret_enc FROM users WHERE id = $1`,
      [user.id],
    );
    const token = randomBytes(32).toString('base64url');
    const state: ChallengeState = { userId: user.id, method, attempts: 0 };
    let setup: MfaChallengeData['setup'];
    if (!row?.mfa_totp_secret_enc) {
      const secret = generateTotpSecret();
      state.setupSecretEnc = encryptSecret(secret);
      const issuer = this.config.get<string>('MFA_ISSUER', 'VISMA IVA');
      setup = { secret, otpauthUrl: otpauthUrl(issuer, user.email, secret) };
    }
    await this.redis.setJsonWithTtl(this.key(token), state, CHALLENGE_TTL_SECONDS);
    return { mfaRequired: true, mfaToken: token, expiresIn: CHALLENGE_TTL_SECONDS, ...(setup ? { setup } : {}) };
  }

  /** Kiểm mã; đúng thì xoá challenge và trả user cần cấp phiên. Sai quá 5 lần → huỷ challenge. */
  async consumeChallenge(token: string, code: string): Promise<{ userId: string; method: 'password' | 'uel_sso' }> {
    const raw = token ? await this.redis.get(this.key(token)) : null;
    if (!raw) {
      throw new UnauthorizedException({
        code: 'AUTH_MFA_CHALLENGE_INVALID',
        message: 'Phiên xác thực đã hết hạn. Vui lòng đăng nhập lại.',
      });
    }
    const state = JSON.parse(raw) as ChallengeState;
    const [row]: Array<{ mfa_totp_secret_enc: string | null; mfa_last_step: string | null }> =
      await this.dataSource.query(`SELECT mfa_totp_secret_enc, mfa_last_step FROM users WHERE id = $1`, [state.userId]);
    const secretEnc = state.setupSecretEnc ?? row?.mfa_totp_secret_enc;
    if (!secretEnc) {
      await this.redis.del(this.key(token));
      throw new UnauthorizedException({ code: 'AUTH_MFA_CHALLENGE_INVALID', message: 'Vui lòng đăng nhập lại.' });
    }
    const lastStep = row?.mfa_last_step != null ? Number(row.mfa_last_step) : null;
    const step = verifyTotp(decryptSecret(secretEnc), code, { lastUsedStep: lastStep });
    if (step == null) {
      state.attempts += 1;
      await this.audit(state.userId, 'auth.mfa.failed', { attempts: state.attempts, method: state.method }, 'warning');
      if (state.attempts >= MAX_ATTEMPTS) {
        await this.redis.del(this.key(token));
        throw new HttpException(
          { code: 'AUTH_MFA_TOO_MANY_ATTEMPTS', message: 'Nhập sai mã quá nhiều lần. Vui lòng đăng nhập lại.' },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
      await this.redis.setJsonWithTtl(this.key(token), state, Math.max(1, await this.redis.ttl(this.key(token))));
      throw new UnauthorizedException({
        code: 'AUTH_MFA_CODE_INVALID',
        message: 'Mã xác thực không đúng.',
        details: { remainingAttempts: MAX_ATTEMPTS - state.attempts },
      });
    }
    await this.redis.del(this.key(token));
    if (state.setupSecretEnc) {
      await this.dataSource.query(
        `UPDATE users SET mfa_totp_secret_enc = $2, mfa_enabled_at = now(), mfa_last_step = $3 WHERE id = $1`,
        [state.userId, state.setupSecretEnc, step],
      );
      await this.audit(state.userId, 'auth.mfa.enrolled', { method: state.method });
    } else {
      await this.dataSource.query(`UPDATE users SET mfa_last_step = $2 WHERE id = $1`, [state.userId, step]);
    }
    return { userId: state.userId, method: state.method };
  }

  /** Quản trị gỡ xác thực 2 lớp của 1 người (mất điện thoại) → lần đăng nhập sau đăng ký lại. */
  async reset(userId: string, byUserId: string): Promise<boolean> {
    const res: unknown = await this.dataSource.query(
      `UPDATE users SET mfa_totp_secret_enc = NULL, mfa_enabled_at = NULL, mfa_last_step = NULL
        WHERE id = $1 AND mfa_totp_secret_enc IS NOT NULL`,
      [userId],
    );
    const changed = Array.isArray(res) && typeof res[1] === 'number' ? res[1] > 0 : false;
    if (changed) await this.audit(byUserId, 'auth.mfa.reset', { targetUserId: userId });
    return changed;
  }

  private key(token: string): string {
    return `auth:mfa:challenge:${token}`;
  }

  private async audit(userId: string, action: string, data: Record<string, unknown>, severity = 'info'): Promise<void> {
    try {
      await this.dataSource.query(
        `INSERT INTO audit_logs (user_id, action_type, entity_type, entity_id, new_value_json, severity, ip_address)
         VALUES ($1, $2, 'user', $3, $4::jsonb, $5, $6)`,
        [userId, action, (data.targetUserId as string) ?? userId, JSON.stringify(data), severity, currentAuditIp()],
      );
    } catch (e) {
      this.logger.warn(`Ghi audit ${action} lỗi: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}
