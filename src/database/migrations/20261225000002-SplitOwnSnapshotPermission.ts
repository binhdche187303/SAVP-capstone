import { MigrationInterface, QueryRunner } from 'typeorm';

const LOG = 'ivss.access_log.read';
const OWN_PHOTO = 'ivss.snapshot.read.self';
const ROLES = ['EMPLOYEE', 'TEACHER'];

/**
 * Nhân viên và giảng viên từng được cấp quyền xem nhật ký ra/vào phòng chỉ để mở ảnh camera của chính mình,
 * nhưng quyền đó mở luôn nhật ký ra/vào của mọi người. Tách phần "ảnh của chính mình" thành quyền riêng.
 */
export class SplitOwnSnapshotPermission20261225000002 implements MigrationInterface {
  name = 'SplitOwnSnapshotPermission20261225000002';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(
      `INSERT INTO permissions (permission_code, permission_name, module_code, action_code, description, is_active)
       SELECT $1::varchar, 'Xem ảnh camera của chính mình', 'ivss', 'read', 'Xem ảnh camera của chính mình', true
        WHERE NOT EXISTS (SELECT 1 FROM permissions WHERE permission_code = $1::varchar)`,
      [OWN_PHOTO],
    );
    await this.swap(q, LOG, OWN_PHOTO);
  }

  public async down(q: QueryRunner): Promise<void> {
    await this.swap(q, OWN_PHOTO, LOG);
    await q.query(`DELETE FROM role_permissions WHERE permission_id IN (SELECT id FROM permissions WHERE permission_code = $1)`, [OWN_PHOTO]);
    await q.query(`DELETE FROM permissions WHERE permission_code = $1`, [OWN_PHOTO]);
  }

  private async swap(q: QueryRunner, from: string, to: string): Promise<void> {
    await q.query(
      `INSERT INTO role_permissions (role_id, permission_id, granted_at)
       SELECT r.id, p.id, now() FROM roles r CROSS JOIN permissions p
        WHERE p.permission_code = $1::varchar AND r.role_code = ANY($2::varchar[])
          AND NOT EXISTS (SELECT 1 FROM role_permissions rp WHERE rp.role_id = r.id AND rp.permission_id = p.id)`,
      [to, ROLES],
    );
    await q.query(
      `DELETE FROM role_permissions
        WHERE permission_id IN (SELECT id FROM permissions WHERE permission_code = $1::varchar)
          AND role_id IN (SELECT id FROM roles WHERE role_code = ANY($2::varchar[]))`,
      [from, ROLES],
    );
  }
}
