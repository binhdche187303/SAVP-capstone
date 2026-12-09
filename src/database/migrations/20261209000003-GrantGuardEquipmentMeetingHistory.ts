import { MigrationInterface, QueryRunner } from 'typeorm';

/** The guard equipment-report page discovers rooms through the user's own meetings. */
export class GrantGuardEquipmentMeetingHistory20261209000003 implements MigrationInterface {
  name = 'GrantGuardEquipmentMeetingHistory20261209000003';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      INSERT INTO role_permissions (role_id, permission_id, granted_at)
      SELECT r.id, p.id, NOW() FROM roles r CROSS JOIN permissions p
      WHERE r.role_code = 'GUARD' AND r.is_active = true
        AND p.permission_code = 'schedule.read.self'
        AND NOT EXISTS (
          SELECT 1 FROM role_permissions rp
          WHERE rp.role_id = r.id AND rp.permission_id = p.id
        )
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DELETE FROM role_permissions
      WHERE role_id IN (SELECT id FROM roles WHERE role_code = 'GUARD')
        AND permission_id IN (
          SELECT id FROM permissions WHERE permission_code = 'schedule.read.self'
        )
    `);
  }
}
