import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Bảo vệ xuất được báo cáo sự kiện an ninh (bản thường) từ trang Cảnh báo an ninh.
 * Chỉ gán quyền đã có; ReportScopeService giới hạn GUARD vào loại `security-alert` và chặn bản quy chuẩn.
 */
export class GrantGuardSecurityAlertExport20261208000001 implements MigrationInterface {
  name = 'GrantGuardSecurityAlertExport20261208000001';

  async up(q: QueryRunner): Promise<void> {
    await q.query(
      `INSERT INTO role_permissions (role_id, permission_id, granted_at)
       SELECT r.id, p.id, NOW() FROM roles r CROSS JOIN permissions p
       WHERE r.role_code = 'GUARD' AND r.is_active = true AND p.permission_code = 'report.center.export'
         AND NOT EXISTS (SELECT 1 FROM role_permissions rp WHERE rp.role_id = r.id AND rp.permission_id = p.id)`,
    );
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(
      `DELETE FROM role_permissions
       WHERE role_id IN (SELECT id FROM roles WHERE role_code = 'GUARD')
         AND permission_id IN (SELECT id FROM permissions WHERE permission_code = 'report.center.export')`,
    );
  }
}
