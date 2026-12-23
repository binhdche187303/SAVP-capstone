import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Khoá đăng ký họp trên SAVP: lịch họp chỉ đồng bộ từ VPĐT. FE đã ẩn trang "Đăng ký họp" nhưng
 * POST /meetings vẫn nhận request của vai trò còn quyền meeting.create.
 * - Tắt quyền (is_active = false): AuthzReadRepository bỏ qua quyền đã tắt.
 * - Gỡ khỏi mọi vai trò: trang phân quyền gửi lại toàn bộ quyền đang gán khi lưu, còn sót quyền
 *   đã tắt thì API trả PERMISSION_INACTIVE và không lưu được vai trò đó.
 * Đồng bộ VPĐT ghi thẳng bảng meetings, không dùng quyền này. down() trả lại đúng vai trò cũ.
 */
const PERMISSION = 'meeting.create';
const BACKUP_KEY = 'backup.meeting_create_roles';

export class DisableMeetingBookingPermission20261223000001 implements MigrationInterface {
  name = 'DisableMeetingBookingPermission20261223000001';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(
      `INSERT INTO system_configs (config_key, config_json, value_type, config_group, description, is_active)
       SELECT $1::varchar, COALESCE(jsonb_agg(rp.role_id), '[]'::jsonb), 'json', 'backup',
              'Vai trò có quyền meeting.create trước khi khoá đăng ký họp', true
         FROM role_permissions rp
         JOIN permissions p ON p.id = rp.permission_id
        WHERE p.permission_code = $2::varchar`,
      [BACKUP_KEY, PERMISSION],
    );
    await q.query(
      `DELETE FROM role_permissions
        WHERE permission_id IN (SELECT id FROM permissions WHERE permission_code = $1)`,
      [PERMISSION],
    );
    await q.query(
      `UPDATE permissions SET is_active = false WHERE permission_code = $1`,
      [PERMISSION],
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(
      `UPDATE permissions SET is_active = true WHERE permission_code = $1`,
      [PERMISSION],
    );
    await q.query(
      `INSERT INTO role_permissions (role_id, permission_id, granted_at)
       SELECT r.id, p.id, NOW()
         FROM system_configs c
        CROSS JOIN LATERAL jsonb_array_elements_text(c.config_json) AS b(role_id)
         JOIN roles r ON r.id = b.role_id::uuid
         JOIN permissions p ON p.permission_code = $2::varchar
        WHERE c.config_key = $1::varchar
          AND NOT EXISTS (SELECT 1 FROM role_permissions x
                           WHERE x.role_id = r.id AND x.permission_id = p.id)`,
      [BACKUP_KEY, PERMISSION],
    );
    await q.query(`DELETE FROM system_configs WHERE config_key = $1`, [
      BACKUP_KEY,
    ]);
  }
}
