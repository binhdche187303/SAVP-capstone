import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Giảng viên phải có đủ quyền của Nhân viên (cộng phần lớp học). Trước đây TEACHER thiếu 2 quyền EMPLOYEE có:
 * - campus_dashboard.employee_summary.read: dashboard tổng hợp của chính mình.
 * - ivss.access_log.read: cần để hiện ảnh sự kiện trong "Lịch sử di chuyển" / chi tiết cuộc họp.
 *   DeviceEventSnapshotService chỉ cho role không thuộc nhóm quản trị xem ảnh của chính họ, nên TEACHER cũng bị giới hạn như EMPLOYEE.
 * Chỉ gán quyền đã có; không tạo quyền mới.
 */
export class GrantTeacherEmployeeParity20261208000002 implements MigrationInterface {
  name = 'GrantTeacherEmployeeParity20261208000002';

  private readonly codes = ['campus_dashboard.employee_summary.read', 'ivss.access_log.read'];

  async up(q: QueryRunner): Promise<void> {
    await q.query(
      `INSERT INTO role_permissions (role_id, permission_id, granted_at)
       SELECT r.id, p.id, NOW() FROM roles r CROSS JOIN permissions p
       WHERE r.role_code = 'TEACHER' AND r.is_active = true AND p.permission_code = ANY($1::varchar[])
         AND NOT EXISTS (SELECT 1 FROM role_permissions rp WHERE rp.role_id = r.id AND rp.permission_id = p.id)`,
      [this.codes],
    );
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(
      `DELETE FROM role_permissions
       WHERE role_id IN (SELECT id FROM roles WHERE role_code = 'TEACHER')
         AND permission_id IN (SELECT id FROM permissions WHERE permission_code = ANY($1::varchar[]))`,
      [this.codes],
    );
  }
}
