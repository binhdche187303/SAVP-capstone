import { MigrationInterface, QueryRunner } from 'typeorm';
import { decryptPii, protectIdNumber } from '../../common/utils/pii-crypto.util.js';

/**
 * ISO F13 — số CCCD/hộ chiếu của khách không còn lưu dạng rõ.
 * Thêm id_number_enc (AES-256-GCM), id_number_hash (HMAC, unique để kiểm trùng), id_number_last4 (hiển thị);
 * mã hoá dữ liệu cũ rồi xoá cột rõ `id_number` (đặt NULL). Cần biến môi trường PII_ENCRYPTION_KEY.
 * down(): giải mã trả lại id_number (cần đúng khoá).
 */
export class EncryptVisitorIdNumber20261219000001 implements MigrationInterface {
  name = 'EncryptVisitorIdNumber20261219000001';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "visitors" ADD COLUMN IF NOT EXISTS "id_number_enc" text`);
    await q.query(`ALTER TABLE "visitors" ADD COLUMN IF NOT EXISTS "id_number_hash" varchar(64)`);
    await q.query(`ALTER TABLE "visitors" ADD COLUMN IF NOT EXISTS "id_number_last4" varchar(4)`);

    const rows: Array<{ id: string; id_number: string }> = await q.query(
      `SELECT id, id_number FROM "visitors" WHERE id_number IS NOT NULL AND id_number_hash IS NULL`,
    );
    for (const r of rows) {
      const p = protectIdNumber(r.id_number);
      if (!p) continue;
      await q.query(
        `UPDATE "visitors" SET id_number_enc = $2, id_number_hash = $3, id_number_last4 = $4 WHERE id = $1`,
        [r.id, p.enc, p.hash, p.last4],
      );
    }

    // Chuẩn hoá (bỏ khoảng trắng, in hoa) có thể làm 2 khách cũ trùng số → giữ khách tạo trước, khách sau bỏ băm
    // (vẫn giữ bản mã hoá + 4 số cuối) để tạo được unique index.
    await q.query(
      `UPDATE "visitors" v SET id_number_hash = NULL
         FROM (SELECT id, row_number() OVER (PARTITION BY id_number_hash ORDER BY created_at, id) AS rn
                 FROM "visitors" WHERE id_number_hash IS NOT NULL AND deleted_at IS NULL) d
        WHERE v.id = d.id AND d.rn > 1`,
    );
    await q.query(`DROP INDEX IF EXISTS "UQ_visitors_id_number"`);
    await q.query(`DROP INDEX IF EXISTS "UQ_visitors_phone_no_id"`);
    await q.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_visitors_id_number_hash" ON "visitors" ("id_number_hash")
        WHERE "id_number_hash" IS NOT NULL AND "deleted_at" IS NULL`,
    );
    await q.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_visitors_phone_no_id" ON "visitors" ("phone_number")
        WHERE "id_number_hash" IS NULL AND "deleted_at" IS NULL`,
    );
    await q.query(`UPDATE "visitors" SET id_number = NULL WHERE id_number IS NOT NULL AND id_number_enc IS NOT NULL`);
  }

  public async down(q: QueryRunner): Promise<void> {
    const rows: Array<{ id: string; id_number_enc: string }> = await q.query(
      `SELECT id, id_number_enc FROM "visitors" WHERE id_number_enc IS NOT NULL`,
    );
    for (const r of rows) {
      await q.query(`UPDATE "visitors" SET id_number = $2 WHERE id = $1`, [r.id, decryptPii(r.id_number_enc)]);
    }
    await q.query(`DROP INDEX IF EXISTS "UQ_visitors_id_number_hash"`);
    await q.query(`DROP INDEX IF EXISTS "UQ_visitors_phone_no_id"`);
    await q.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_visitors_id_number" ON "visitors" ("id_number") WHERE "id_number" IS NOT NULL AND "deleted_at" IS NULL`,
    );
    await q.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_visitors_phone_no_id" ON "visitors" ("phone_number") WHERE "id_number" IS NULL AND "deleted_at" IS NULL`,
    );
    await q.query(`ALTER TABLE "visitors" DROP COLUMN IF EXISTS "id_number_last4"`);
    await q.query(`ALTER TABLE "visitors" DROP COLUMN IF EXISTS "id_number_hash"`);
    await q.query(`ALTER TABLE "visitors" DROP COLUMN IF EXISTS "id_number_enc"`);
  }
}
