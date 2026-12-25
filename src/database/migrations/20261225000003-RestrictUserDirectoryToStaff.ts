import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BMAC-03: Danh bạ người dùng (GET /users — họ tên, e-mail, mã) không nên mở cho
 * sinh viên và bảo vệ. Hai vai này không có màn nào gọi danh bạ (BookMeeting và các
 * bộ chọn người dự chỉ nhân viên/giảng viên/quản lý dùng; luồng khách của bảo vệ dùng
 * HostPicker riêng, không gọi /users). Gỡ quyền `accounts.user.list` khỏi STUDENT,
 * GUARD để tránh lộ e-mail toàn trường cho mọi tài khoản.
 *
 * down() trả lại đúng hai dòng đã gỡ.
 */
const REMOVE: Record<string, string[]> = {
  STUDENT: ['accounts.user.list'],
  GUARD: ['accounts.user.list'],
};

function pairs(m: Record<string, string[]>): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (const [role, codes] of Object.entries(m)) {
    for (const code of codes) out.push([role, code]);
  }
  return out;
}

async function grant(q: QueryRunner, m: Record<string, string[]>): Promise<void> {
  for (const [role, code] of pairs(m)) {
    await q.query(
      `INSERT INTO role_permissions (role_id, permission_id, granted_at)
       SELECT r.id, p.id, NOW() FROM roles r, permissions p
        WHERE r.role_code = $1 AND p.permission_code = $2
          AND NOT EXISTS (SELECT 1 FROM role_permissions x
                           WHERE x.role_id = r.id AND x.permission_id = p.id)`,
      [role, code],
    );
  }
}

async function revoke(q: QueryRunner, m: Record<string, string[]>): Promise<void> {
  for (const [role, code] of pairs(m)) {
    await q.query(
      `DELETE FROM role_permissions
        WHERE role_id IN (SELECT id FROM roles WHERE role_code = $1)
          AND permission_id IN (SELECT id FROM permissions WHERE permission_code = $2)`,
      [role, code],
    );
  }
}

export class RestrictUserDirectoryToStaff20261225000003
  implements MigrationInterface
{
  name = 'RestrictUserDirectoryToStaff20261225000003';

  public async up(q: QueryRunner): Promise<void> {
    await revoke(q, REMOVE);
  }

  public async down(q: QueryRunner): Promise<void> {
    await grant(q, REMOVE);
  }
}
