import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Trường yêu cầu SysAdmin có đủ tính năng: thêm các màn nghiệp vụ của BizAdmin vào menu
 * SysAdmin (Tổ chức, Phân tích, Chuyên cần). Chỉ gán quyền mà các màn đó cần — không gán
 * quyền điều hành cuộc họp (biên bản, ghi hình, transcript...) vì SysAdmin không chủ trì họp.
 */
export class GrantSystemAdminBusinessScreens20261209000002 implements MigrationInterface {
  name = 'GrantSystemAdminBusinessScreens20261209000002';

  private readonly codes = [
    // Phòng họp
    'room.create', 'room.update', 'room.delete',
    // Trang thiết bị
    'equipment.read', 'equipment.create', 'equipment.delete', 'equipment.assign',
    'equipment.confirm_fault', 'equipment.resolve_fault', 'equipment.report_fault',
    // Phòng ban
    'department.create', 'department.update', 'department.deactivate',
    // Vai trò lịch họp
    'meeting.calendar_role.manage',
    // Danh sách định danh
    'account.biometric.review', 'account.biometric.download',
    // Hiệu suất phòng họp
    'room.utilization.read', 'room.noshow.release', 'room.noshow.update',
    // Chuyên cần phòng ban (danh sách cuộc họp toàn trường, chỉ xem)
    'meeting.read.all',
    // Chuyên cần lớp học
    'class.attendance.stats.read', 'class.attendance.export',
    // Cấu hình điểm danh
    'attendance.violation_rule.manage',
  ];

  async up(q: QueryRunner): Promise<void> {
    await q.query(
      `INSERT INTO role_permissions (role_id, permission_id, granted_at)
       SELECT r.id, p.id, NOW() FROM roles r CROSS JOIN permissions p
       WHERE r.role_code = 'SYSTEM_ADMIN' AND r.is_active = true AND p.permission_code = ANY($1)
         AND NOT EXISTS (SELECT 1 FROM role_permissions rp WHERE rp.role_id = r.id AND rp.permission_id = p.id)`,
      [this.codes],
    );
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(
      `DELETE FROM role_permissions
       WHERE role_id IN (SELECT id FROM roles WHERE role_code = 'SYSTEM_ADMIN')
         AND permission_id IN (SELECT id FROM permissions WHERE permission_code = ANY($1))`,
      [this.codes],
    );
  }
}
