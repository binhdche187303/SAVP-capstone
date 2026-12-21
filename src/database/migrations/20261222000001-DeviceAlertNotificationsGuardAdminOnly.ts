import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Thông báo camera mất kết nối / có tín hiệu lại (notification_type = device_offline_alert) chỉ dành
 * cho Bảo vệ (GUARD) và Quản trị hệ thống (SYSTEM_ADMIN). Bộ gửi đã lọc người nhận từ nay; migration
 * này gỡ những người không thuộc 2 vai trò đó khỏi các thông báo đã gửi trước đây, để chuông và
 * trang Thông báo của họ không còn hiện các thông báo này.
 *
 * down(): không khôi phục được danh sách người nhận cũ (không cần, chỉ là dọn hiển thị).
 */
export class DeviceAlertNotificationsGuardAdminOnly20261222000001 implements MigrationInterface {
  name = 'DeviceAlertNotificationsGuardAdminOnly20261222000001';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      WITH allowed AS (
        SELECT DISTINCT ur.user_id::text AS uid
          FROM user_roles ur JOIN roles r ON r.id = ur.role_id
         WHERE ur.is_active = true AND r.role_code IN ('GUARD', 'SYSTEM_ADMIN')
      )
      UPDATE notifications n
         SET recipient_user_ids_json = COALESCE((
               SELECT jsonb_agg(x.v)
                 FROM jsonb_array_elements(n.recipient_user_ids_json) x(v)
                WHERE x.v #>> '{}' IN (SELECT uid FROM allowed)), '[]'::jsonb)
       WHERE n.notification_type = 'device_offline_alert'
         AND jsonb_typeof(n.recipient_user_ids_json) = 'array'
         AND EXISTS (
               SELECT 1 FROM jsonb_array_elements(n.recipient_user_ids_json) x(v)
                WHERE x.v #>> '{}' NOT IN (SELECT uid FROM allowed))`);
  }

  public async down(): Promise<void> {
    // Không khôi phục.
  }
}
