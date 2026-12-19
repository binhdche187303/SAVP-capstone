import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * ISO F14 — lịch sử đồng ý / rút đồng ý xử lý dữ liệu khuôn mặt, do CHÍNH người dùng thực hiện,
 * kèm phiên bản điều khoản. Không backfill: dữ liệu cũ (kể cả do quản trị nhập hộ) sẽ được hỏi
 * xác nhận ở lần đăng nhập kế tiếp.
 */
export class CreateBiometricConsents20261219000003 implements MigrationInterface {
  name = 'CreateBiometricConsents20261219000003';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE IF NOT EXISTS "biometric_consents" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
        "action" varchar(16) NOT NULL CHECK ("action" IN ('granted', 'withdrawn')),
        "terms_version" varchar(32) NOT NULL,
        "source" varchar(32) NOT NULL,
        "ip_address" varchar(64),
        "user_agent" text,
        "created_at" timestamptz NOT NULL DEFAULT clock_timestamp()
      )`);
    await q.query(
      `CREATE INDEX IF NOT EXISTS "IDX_biometric_consents_user_time" ON "biometric_consents" ("user_id", "created_at" DESC)`,
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS "biometric_consents"`);
  }
}
