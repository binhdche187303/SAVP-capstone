import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Trưởng đơn vị (MANAGER) chỉ xem lịch sử di chuyển của chính mình, không xem người trong phòng ban.
 * Gỡ zones.gate_log.read (quyền xem hành trình / truy vết người khác). Trang "Lịch sử di chuyển của
 * tôi" dùng route /campus/user-journey/me không cần quyền này. down() cấp lại.
 */
const PERMISSION = 'zones.gate_log.read';

export class ManagerJourneySelfOnly20261222000004 implements MigrationInterface {
  name = 'ManagerJourneySelfOnly20261222000004';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(
      `DELETE FROM role_permissions
        WHERE role_id IN (SELECT id FROM roles WHERE role_code = 'MANAGER')
          AND permission_id IN (SELECT id FROM permissions WHERE permission_code = $1)`,
      [PERMISSION],
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(
      `INSERT INTO role_permissions (role_id, permission_id, granted_at)
       SELECT r.id, p.id, NOW() FROM roles r JOIN permissions p ON p.permission_code = $1
        WHERE r.role_code = 'MANAGER'
          AND NOT EXISTS (SELECT 1 FROM role_permissions x WHERE x.role_id = r.id AND x.permission_id = p.id)`,
      [PERMISSION],
    );
  }
}
