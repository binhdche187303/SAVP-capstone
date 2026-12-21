import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Trưởng đơn vị (MANAGER):
 * - Cấp lại các quyền ĐỌC mà trang chủ /manager và các trang trong menu gọi tới. Thiếu quyền ⇒ 403
 *   (vd khối "Hôm nay của bạn" gọi /campus-dashboard/employee-summary — quyền này bị
 *   PrunePermissionsWithoutScreens gỡ khỏi MANAGER).
 * - Gỡ quyền cảnh báo an ninh: trưởng đơn vị không vận hành an ninh, không nhận thông báo an ninh
 *   (bộ gửi cảnh báo chọn người nhận theo quyền security_alert.read).
 * Idempotent; down() trả lại như trước.
 */
const GRANT = [
  'analytics.overview.read',
  'analytics.room.read',
  'analytics.attendance.read',
  'analytics.meeting.read',
  'campus_dashboard.manager_summary.read',
  'campus_dashboard.employee_summary.read',
  'department.read',
  'ivss.presence.read',
  'meeting_request.read',
  'schedule.read.self',
];
const REVOKE = ['security_alert.read', 'security_alert.acknowledge', 'security_alert.resolve'];

export class ManagerDashboardPermissions20261221000004 implements MigrationInterface {
  name = 'ManagerDashboardPermissions20261221000004';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(
      `INSERT INTO role_permissions (role_id, permission_id, granted_at)
       SELECT r.id, p.id, NOW() FROM roles r JOIN permissions p ON p.permission_code = ANY($1)
        WHERE r.role_code = 'MANAGER'
          AND NOT EXISTS (SELECT 1 FROM role_permissions x WHERE x.role_id = r.id AND x.permission_id = p.id)`,
      [GRANT],
    );
    await q.query(
      `DELETE FROM role_permissions
        WHERE role_id IN (SELECT id FROM roles WHERE role_code = 'MANAGER')
          AND permission_id IN (SELECT id FROM permissions WHERE permission_code = ANY($1))`,
      [REVOKE],
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(
      `INSERT INTO role_permissions (role_id, permission_id, granted_at)
       SELECT r.id, p.id, NOW() FROM roles r JOIN permissions p ON p.permission_code = 'security_alert.read'
        WHERE r.role_code = 'MANAGER'
          AND NOT EXISTS (SELECT 1 FROM role_permissions x WHERE x.role_id = r.id AND x.permission_id = p.id)`,
    );
  }
}
