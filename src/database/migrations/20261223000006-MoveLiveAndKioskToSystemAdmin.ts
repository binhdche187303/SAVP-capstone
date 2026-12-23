import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Chuyển "Cuộc họp đang diễn ra" và "Máy điểm danh" từ Quản trị nghiệp vụ sang Quản trị hệ thống.
 * Gỡ hai quyền khỏi mọi vai trò khác, chỉ SYSTEM_ADMIN giữ. Link và máy đã tạo vẫn dùng bình
 * thường vì không gắn với vai trò của người tạo. down() trả lại cho BUSINESS_ADMIN.
 */
const PERMISSIONS = ['meeting.live.manage', 'attendance.kiosk.manage'];

export class MoveLiveAndKioskToSystemAdmin20261223000006 implements MigrationInterface {
  name = 'MoveLiveAndKioskToSystemAdmin20261223000006';

  public up(q: QueryRunner): Promise<void> {
    return this.giveOnlyTo(q, 'SYSTEM_ADMIN');
  }

  public down(q: QueryRunner): Promise<void> {
    return this.giveOnlyTo(q, 'BUSINESS_ADMIN');
  }

  private async giveOnlyTo(q: QueryRunner, roleCode: string): Promise<void> {
    const params = [PERMISSIONS, roleCode];
    await q.query(
      `DELETE FROM role_permissions
        WHERE permission_id IN (SELECT id FROM permissions WHERE permission_code = ANY($1::varchar[]))
          AND role_id IN (SELECT id FROM roles WHERE role_code <> $2::varchar)`,
      params,
    );
    await q.query(
      `INSERT INTO role_permissions (role_id, permission_id, granted_at)
       SELECT r.id, p.id, NOW() FROM roles r CROSS JOIN permissions p
        WHERE p.permission_code = ANY($1::varchar[]) AND r.role_code = $2::varchar
          AND NOT EXISTS (SELECT 1 FROM role_permissions x WHERE x.role_id = r.id AND x.permission_id = p.id)`,
      params,
    );
  }
}
