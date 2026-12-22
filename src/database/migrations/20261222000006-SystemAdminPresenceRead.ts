import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Quản trị hệ thống (SYSTEM_ADMIN): cấp lại quyền ivss.presence.read.
 * Trang /system-admin/meeting-attendance ("Chuyên cần phòng ban" → "Xem chuyên cần") gọi
 * GET /ivss/meetings/:id/presence (+ /presence/:userId, /presence/report, /access-events),
 * đều yêu cầu quyền này. PrunePermissionsWithoutScreens đã gỡ nó khỏi SYSTEM_ADMIN ⇒ 403.
 * Idempotent; down() gỡ lại.
 */
export class SystemAdminPresenceRead20261222000006 implements MigrationInterface {
  name = 'SystemAdminPresenceRead20261222000006';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(
      `INSERT INTO role_permissions (role_id, permission_id, granted_at)
       SELECT r.id, p.id, NOW() FROM roles r JOIN permissions p ON p.permission_code = 'ivss.presence.read'
        WHERE r.role_code = 'SYSTEM_ADMIN'
          AND NOT EXISTS (SELECT 1 FROM role_permissions x WHERE x.role_id = r.id AND x.permission_id = p.id)`,
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(
      `DELETE FROM role_permissions
        WHERE role_id IN (SELECT id FROM roles WHERE role_code = 'SYSTEM_ADMIN')
          AND permission_id IN (SELECT id FROM permissions WHERE permission_code = 'ivss.presence.read')`,
    );
  }
}
