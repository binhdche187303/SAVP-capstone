import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Lưu lượng & Heatmap (campus_dashboard.traffic.read) chỉ Quản trị hệ thống xem. Gỡ quyền khỏi mọi
 * vai trò khác (BUSINESS_ADMIN, MANAGER...). Menu và route FE ẩn theo quyền này (screenRegistry), nên
 * sau này muốn mở lại cho vai trò nào chỉ cần bật ở màn Vai trò & Phân quyền.
 * Đảm bảo SYSTEM_ADMIN có quyền. down() cấp lại cho BUSINESS_ADMIN và MANAGER.
 */
const PERMISSION = 'campus_dashboard.traffic.read';

export class HeatmapSystemAdminOnly20261222000002 implements MigrationInterface {
  name = 'HeatmapSystemAdminOnly20261222000002';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(
      `DELETE FROM role_permissions
        WHERE permission_id IN (SELECT id FROM permissions WHERE permission_code = $1)
          AND role_id IN (SELECT id FROM roles WHERE role_code <> 'SYSTEM_ADMIN')`,
      [PERMISSION],
    );
    await q.query(
      `INSERT INTO role_permissions (role_id, permission_id, granted_at)
       SELECT r.id, p.id, NOW() FROM roles r JOIN permissions p ON p.permission_code = $1
        WHERE r.role_code = 'SYSTEM_ADMIN'
          AND NOT EXISTS (SELECT 1 FROM role_permissions x WHERE x.role_id = r.id AND x.permission_id = p.id)`,
      [PERMISSION],
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(
      `INSERT INTO role_permissions (role_id, permission_id, granted_at)
       SELECT r.id, p.id, NOW() FROM roles r JOIN permissions p ON p.permission_code = $1
        WHERE r.role_code IN ('BUSINESS_ADMIN', 'MANAGER')
          AND NOT EXISTS (SELECT 1 FROM role_permissions x WHERE x.role_id = r.id AND x.permission_id = p.id)`,
      [PERMISSION],
    );
  }
}
