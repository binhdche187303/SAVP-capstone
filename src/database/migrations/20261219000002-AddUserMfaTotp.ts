import { MigrationInterface, QueryRunner } from 'typeorm';

/** ISO F15 — xác thực 2 lớp TOTP cho tài khoản quản trị: khoá (mã hoá), thời điểm bật, bước đã dùng gần nhất. */
export class AddUserMfaTotp20261219000002 implements MigrationInterface {
  name = 'AddUserMfaTotp20261219000002';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "mfa_totp_secret_enc" text`);
    await q.query(`ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "mfa_enabled_at" timestamptz`);
    await q.query(`ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "mfa_last_step" bigint`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "users" DROP COLUMN IF EXISTS "mfa_last_step"`);
    await q.query(`ALTER TABLE "users" DROP COLUMN IF EXISTS "mfa_enabled_at"`);
    await q.query(`ALTER TABLE "users" DROP COLUMN IF EXISTS "mfa_totp_secret_enc"`);
  }
}
