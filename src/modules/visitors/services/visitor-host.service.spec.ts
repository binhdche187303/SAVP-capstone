import { DataSource } from 'typeorm';
import { VisitorHostService } from './visitor-host.service.js';
import { resolveNonStaffDepartmentIds } from '../../../common/utils/non-staff-department.util.js';

jest.mock('../../../common/utils/non-staff-department.util.js', () => ({
  resolveNonStaffDepartmentIds: jest.fn(),
}));

describe('VisitorHostService search', () => {
  const query = jest.fn();
  const service = new VisitorHostService({ query } as unknown as DataSource);

  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(resolveNonStaffDepartmentIds).mockResolvedValue(['excluded-department']);
    query.mockResolvedValue([]);
  });

  it('ranks name matches before department-only matches before limiting results', async () => {
    await service.search(' quy ');
    const [sql, params] = query.mock.calls[0];
    expect(sql).toMatch(/ORDER BY CASE\s+WHEN unaccent\(u.full_name\) ILIKE unaccent\(\$3\) THEN 0\s+WHEN unaccent\(u.full_name\) ILIKE unaccent\(\$1\) THEN 1\s+ELSE 2\s+END, u.full_name, u.id LIMIT 10/);
    expect(sql).toContain("u.account_status = 'active'");
    expect(sql).toContain("r.role_code IN ('STUDENT','VISITOR','PARTNER')");
    expect(params).toEqual(['%quy%', ['excluded-department'], 'quy%']);
  });

  it('does not search with fewer than 3 characters (chống dò danh bạ)', async () => {
    expect(await service.search(' q ')).toEqual([]);
    expect(await service.search('ng')).toEqual([]);
    expect(query).not.toHaveBeenCalled();
    await service.search('ngu');
    expect(query.mock.calls[0][1]).toEqual(['%ngu%', ['excluded-department'], 'ngu%']);
  });

  it('does not return internal departmentId', async () => {
    query.mockResolvedValue([{ id: 'u1', full_name: 'A', department_id: 'd1', department_name: 'Khoa' }]);
    expect(await service.search('abc')).toEqual([{ id: 'u1', fullName: 'A', departmentName: 'Khoa' }]);
  });

  it('escapes SQL pattern characters for both name priorities', async () => {
    await service.search('a_%');
    expect(query.mock.calls[0][1]).toEqual(['%a\\_\\%%', ['excluded-department'], 'a\\_\\%%']);
  });

  it('does not search empty or whitespace-only input', async () => {
    expect(await service.search('   ')).toEqual([]);
    expect(query).not.toHaveBeenCalled();
  });
});
