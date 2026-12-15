import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { resolveNonStaffDepartmentIds } from '../../../common/utils/non-staff-department.util.js';

/** id giữ lại vì link mời `?host=<id>` và đăng ký cần; không trả departmentId nội bộ. */
export interface PublicHost {
  id: string;
  fullName: string;
  departmentName: string;
}

/** Tối thiểu 3 ký tự để không dò được danh bạ bằng 1–2 ký tự. */
export const HOST_SEARCH_MIN_LENGTH = 3;

/**
 * Chỉ cán bộ/nhân viên: loại người mà mọi role đang hoạt động đều là role ngoài biên chế
 * (sinh viên đồng bộ UEL có đơn vị = khoa nên trước đây lọt vào kết quả).
 */
const STAFF_ONLY_SQL = `NOT (
            EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id
                     WHERE ur.user_id = u.id AND ur.is_active AND r.role_code IN ('STUDENT','VISITOR','PARTNER'))
            AND NOT EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id
                     WHERE ur.user_id = u.id AND ur.is_active AND r.role_code NOT IN ('STUDENT','VISITOR','PARTNER'))
          )`;

const escapeLike = (s: string): string => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/** Tìm người cần gặp cho trang công khai (BR-V20): chỉ họ tên + đơn vị, cán bộ đang hoạt động (không SV/đối tác/khách), tối thiểu 3 ký tự. */
@Injectable()
export class VisitorHostService {
  constructor(private readonly dataSource: DataSource) {}

  async search(q: string): Promise<PublicHost[]> {
    const term = q.trim().replace(/\s+/g, ' ');
    if (term.length < HOST_SEARCH_MIN_LENGTH) return [];
    const nonStaff = await resolveNonStaffDepartmentIds(this.dataSource);
    const rows: Array<{ id: string; full_name: string; department_id: string | null; department_name: string | null }> = await this.dataSource.query(
      `SELECT u.id, u.full_name, u.department_id, d.department_name
         FROM users u LEFT JOIN departments d ON d.id = u.department_id
        WHERE u.deleted_at IS NULL AND u.account_status = 'active' AND u.employment_status IN ('active','probation')
          AND (u.department_id IS NULL OR NOT (u.department_id = ANY($2::uuid[])))
          AND ${STAFF_ONLY_SQL}
          AND (unaccent(u.full_name) ILIKE unaccent($1) OR unaccent(COALESCE(d.department_name,'')) ILIKE unaccent($1))
        ORDER BY CASE
          WHEN unaccent(u.full_name) ILIKE unaccent($3) THEN 0
          WHEN unaccent(u.full_name) ILIKE unaccent($1) THEN 1
          ELSE 2
        END, u.full_name, u.id LIMIT 10`,
      [`%${escapeLike(term)}%`, nonStaff, `${escapeLike(term)}%`],
    );
    return rows.map((r) => ({ id: r.id, fullName: r.full_name, departmentName: r.department_name ?? '' }));
  }

  async findById(id: string): Promise<PublicHost | null> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
    const nonStaff = await resolveNonStaffDepartmentIds(this.dataSource);
    const rows: Array<{ id: string; full_name: string; department_id: string | null; department_name: string | null }> = await this.dataSource.query(
      `SELECT u.id, u.full_name, u.department_id, d.department_name
         FROM users u LEFT JOIN departments d ON d.id = u.department_id
        WHERE u.id = $1 AND u.deleted_at IS NULL AND u.account_status = 'active' AND u.employment_status IN ('active','probation')
          AND (u.department_id IS NULL OR NOT (u.department_id = ANY($2::uuid[])))
          AND ${STAFF_ONLY_SQL}`,
      [id, nonStaff],
    );
    const r = rows[0];
    return r ? { id: r.id, fullName: r.full_name, departmentName: r.department_name ?? '' } : null;
  }
}
