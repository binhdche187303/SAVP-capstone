import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * users.leadership_title_source: 'uel_api' (đồng bộ theo chuc_vu UEL) | 'manual' (gán ở màn
 * Vai trò lịch họp — đồng bộ không ghi đè). Chức danh đang có trước migration coi là gán tay.
 */
export class LeadershipTitleSource20261221000003 implements MigrationInterface {
  name = 'LeadershipTitleSource20261221000003';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      ALTER TABLE users ADD COLUMN IF NOT EXISTS leadership_title_source varchar(10)
        CHECK (leadership_title_source IN ('uel_api', 'manual'))
    `);
    await q.query(`
      UPDATE users SET leadership_title_source = 'manual'
       WHERE leadership_title IS NOT NULL AND leadership_title_source IS NULL
    `);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE users DROP COLUMN IF EXISTS leadership_title_source`);
  }
}
