import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Bảo vệ báo hỏng thiết bị (camera, barrier...) từ menu Tiện ích → /guard/equipments.
 * Chỉ gán quyền đã có, giống Nhân viên/Giảng viên.
 */
export class GrantGuardEquipmentReport20261209000001 implements MigrationInterface {
  name = 'GrantGuardEquipmentReport20261209000001';

  private readonly codes = ['equipment.read', 'equipment.report_fault'];

  async up(q: QueryRunner): Promise<void> {
    await q.query(
      `INSERT INTO role_permissions (role_id, permission_id, granted_at)
       SELECT r.id, p.id, NOW() FROM roles r CROSS JOIN permissions p
       WHERE r.role_code = 'GUARD' AND r.is_active = true AND p.permission_code = ANY($1)
         AND NOT EXISTS (SELECT 1 FROM role_permissions rp WHERE rp.role_id = r.id AND rp.permission_id = p.id)`,
      [this.codes],
    );
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(
      `DELETE FROM role_permissions
       WHERE role_id IN (SELECT id FROM roles WHERE role_code = 'GUARD')
         AND permission_id IN (SELECT id FROM permissions WHERE permission_code = ANY($1))`,
      [this.codes],
    );
  }
}
