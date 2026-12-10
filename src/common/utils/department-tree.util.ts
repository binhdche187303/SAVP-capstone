/**
 * Phòng ban là cây (departments.parent_department_id, đồng bộ từ UEL ma_phong_ban_cha): Trường → Khoa → Bộ môn…
 * Chọn / quản lý một đơn vị nghĩa là cả đơn vị đó và mọi đơn vị con, cháu bên dưới — không chỉ đúng một dòng.
 * UNION (không ALL) nên dữ liệu lỡ có vòng lặp cha–con vẫn dừng.
 */
export const departmentSubtreeSql = (rootIdsSql: string): string =>
  `WITH RECURSIVE dept_subtree(id) AS (${rootIdsSql} UNION SELECT c.id FROM departments c JOIN dept_subtree s ON c.parent_department_id = s.id WHERE c.deleted_at IS NULL) SELECT id FROM dept_subtree`;

/** Cây con của các id truyền vào bằng tham số mảng uuid, vd `departmentSubtreeOfParam('$3')`. */
export const departmentSubtreeOfParam = (param: string): string =>
  departmentSubtreeSql(`SELECT unnest(${param}::uuid[])`);

const MANAGED_ROOTS = `SELECT id FROM departments WHERE (manager_user_id = $1 OR EXISTS (SELECT 1 FROM users bgh WHERE bgh.id = $1 AND bgh.leadership_title IS NOT NULL))`;

/** Đơn vị đang hoạt động do $1 quản lý (Ban giám hiệu — có leadership_title — quản lý mọi đơn vị) + toàn bộ đơn vị con. */
export const MANAGED_DEPARTMENTS_SQL = departmentSubtreeSql(`${MANAGED_ROOTS} AND is_active = true`);

/** Như MANAGED_DEPARTMENTS_SQL nhưng không lọc trạng thái (báo cáo lịch sử vẫn tính đơn vị đã ngưng). */
export const MANAGED_DEPARTMENTS_ANY_STATUS_SQL = departmentSubtreeSql(MANAGED_ROOTS);

type Queryable = { query: (sql: string, params?: unknown[]) => Promise<unknown> };

/** Mở rộng danh sách id phòng ban thành chính chúng + mọi đơn vị con (giữ nguyên thứ tự không đảm bảo). */
export async function expandDepartmentIds(db: Queryable, ids: readonly string[]): Promise<string[]> {
  const roots = [...new Set(ids.filter(Boolean))];
  if (!roots.length) return [];
  const rows = (await db.query(departmentSubtreeOfParam('$1'), [roots])) as Array<{ id: string }>;
  return rows.map((r) => r.id);
}
