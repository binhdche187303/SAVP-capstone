import {
  departmentSubtreeOfParam,
  expandDepartmentIds,
  MANAGED_DEPARTMENTS_ANY_STATUS_SQL,
  MANAGED_DEPARTMENTS_SQL,
} from './department-tree.util';

describe('department-tree.util', () => {
  it('cây con: đệ quy theo parent_department_id, UNION để không lặp vô hạn, bỏ đơn vị đã xóa', () => {
    const sql = departmentSubtreeOfParam('$3');
    expect(sql).toContain('WITH RECURSIVE dept_subtree(id) AS (SELECT unnest($3::uuid[]) UNION SELECT c.id');
    expect(sql).toContain('c.parent_department_id = s.id');
    expect(sql).toContain('c.deleted_at IS NULL');
    expect(sql).not.toContain('UNION ALL');
  });

  it('đơn vị quản lý gồm cả cây con; bản cho báo cáo không lọc trạng thái', () => {
    expect(MANAGED_DEPARTMENTS_SQL).toContain('manager_user_id = $1');
    expect(MANAGED_DEPARTMENTS_SQL).toContain('AND is_active = true');
    expect(MANAGED_DEPARTMENTS_SQL).toContain('WITH RECURSIVE');
    expect(MANAGED_DEPARTMENTS_ANY_STATUS_SQL).not.toContain('is_active');
  });

  it('expandDepartmentIds: bỏ trùng / rỗng, không gọi DB khi không có id', async () => {
    const db = { query: jest.fn().mockResolvedValue([{ id: 'k' }, { id: 'bm1' }, { id: 'bm2' }]) };
    await expect(expandDepartmentIds(db, [])).resolves.toEqual([]);
    expect(db.query).not.toHaveBeenCalled();
    await expect(expandDepartmentIds(db, ['k', 'k', ''])).resolves.toEqual(['k', 'bm1', 'bm2']);
    expect(db.query).toHaveBeenCalledWith(expect.stringContaining('unnest($1::uuid[])'), [['k']]);
  });
});
