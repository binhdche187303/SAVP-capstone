import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Máy điểm danh lưu động (docs/superpowers/specs/2026-12-23-attendance-kiosk-design.md).
 * - attendance_kiosks: mỗi máy một link, gắn với một phòng. Chỉ lưu SHA-256 của chuỗi link và
 *   của khóa máy (máy đầu tiên mở link).
 * - attendance_kiosk_scans: các lượt điểm danh mới ghi từ máy, kèm ảnh lúc quét để hậu kiểm.
 * - Quyền attendance.kiosk.manage: chỉ BUSINESS_ADMIN.
 */
const PERMISSION = 'attendance.kiosk.manage';

export class CreateAttendanceKiosks20261223000004 implements MigrationInterface {
  name = 'CreateAttendanceKiosks20261223000004';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE attendance_kiosks (
        id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        name varchar(80) NOT NULL,
        room_id uuid NULL REFERENCES rooms(id) ON DELETE SET NULL,
        token_hash char(64) NOT NULL,
        device_hash char(64) NULL,
        last_seen_at timestamptz NULL,
        created_by uuid NULL REFERENCES users(id) ON DELETE SET NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        revoked_at timestamptz NULL,
        CONSTRAINT uq_attendance_kiosks_token UNIQUE (token_hash)
      )`);
    await q.query(`
      CREATE TABLE attendance_kiosk_scans (
        id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        kiosk_id uuid NOT NULL REFERENCES attendance_kiosks(id) ON DELETE CASCADE,
        meeting_id uuid NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        scanned_at timestamptz NOT NULL,
        score numeric(4,3) NOT NULL,
        media_file_id uuid NULL REFERENCES media_files(id) ON DELETE SET NULL
      )`);
    await q.query(
      `CREATE INDEX idx_attendance_kiosk_scans_kiosk ON attendance_kiosk_scans (kiosk_id, scanned_at DESC)`,
    );
    // Trang live hỏi vài giây một lần xem ai vừa quét ở máy; bảng này chưa có index theo cuộc họp.
    await q.query(
      `CREATE INDEX idx_attendance_events_kiosk ON attendance_events (meeting_id, user_id, event_time DESC) WHERE source_type = 'kiosk'`,
    );
    await q.query(
      `INSERT INTO permissions (permission_code, permission_name, module_code, action_code, description, is_active)
       SELECT $1::varchar, $2::varchar, 'attendance', 'manage', $2::varchar, true
        WHERE NOT EXISTS (SELECT 1 FROM permissions WHERE permission_code = $1::varchar)`,
      [PERMISSION, 'Quản lý máy điểm danh tại phòng họp'],
    );
    await q.query(
      `INSERT INTO role_permissions (role_id, permission_id, granted_at)
       SELECT r.id, p.id, NOW() FROM roles r CROSS JOIN permissions p
        WHERE p.permission_code = $1::varchar AND r.role_code = $2::varchar
          AND NOT EXISTS (SELECT 1 FROM role_permissions rp WHERE rp.role_id = r.id AND rp.permission_id = p.id)`,
      [PERMISSION, 'BUSINESS_ADMIN'],
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(
      `DELETE FROM role_permissions WHERE permission_id IN (SELECT id FROM permissions WHERE permission_code = $1)`,
      [PERMISSION],
    );
    await q.query(`DELETE FROM permissions WHERE permission_code = $1`, [
      PERMISSION,
    ]);
    await q.query(`DROP INDEX IF EXISTS idx_attendance_events_kiosk`);
    await q.query(`DROP TABLE IF EXISTS attendance_kiosk_scans`);
    await q.query(`DROP TABLE IF EXISTS attendance_kiosks`);
  }
}
