import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddSchoolVehicleOwnership20261209000004 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE vehicle_registrations ADD COLUMN owner_type varchar(20) NOT NULL DEFAULT 'personal'`,
    );
    await queryRunner.query(
      `ALTER TABLE vehicle_registrations ALTER COLUMN user_id DROP NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE vehicle_registrations ADD CONSTRAINT chk_vehicle_owner CHECK ((owner_type = 'personal' AND user_id IS NOT NULL) OR (owner_type = 'school' AND user_id IS NULL))`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const rows = await queryRunner.query(
      `SELECT id FROM vehicle_registrations WHERE user_id IS NULL LIMIT 1`,
    );
    if (rows.length)
      throw new Error('Không thể hoàn tác khi còn xe nhà trường.');
    await queryRunner.query(
      `ALTER TABLE vehicle_registrations DROP CONSTRAINT chk_vehicle_owner`,
    );
    await queryRunner.query(
      `ALTER TABLE vehicle_registrations ALTER COLUMN user_id SET NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE vehicle_registrations DROP COLUMN owner_type`,
    );
  }
}
