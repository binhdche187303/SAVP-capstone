import { ForbiddenException } from '@nestjs/common';
import { AttendancePenaltyReportService } from './attendance-penalty-report.service';

/** DataSource giả: trả theo đoạn SQL nhận diện được, còn lại []. */
function makeService(opts: {
  roles: string[];
  ownDept: string | null;
  managed: string[];
  targetInScope?: boolean;
}) {
  const query = jest.fn(async (sql: string) => {
    if (sql.includes('SELECT department_id, leadership_title')) {
      return [{ department_id: opts.ownDept, leadership_title: null }];
    }
    if (sql.includes('FROM system_configs')) return [];
    if (sql.includes('WHERE manager_user_id = $1')) return opts.managed.map((id) => ({ id }));
    if (sql.includes('SELECT 1 FROM users WHERE id = $1 AND department_id IN')) {
      return opts.targetInScope ? [{ '?column?': 1 }] : [];
    }
    return [];
  });
  const authz = { getEffectiveRolesAndPermissions: jest.fn(async () => ({ roles: opts.roles, permissions: [] })) };
  return { service: new AttendancePenaltyReportService({ query } as any, authz as any), query };
}

describe('AttendancePenaltyReportService — phạm vi trưởng đơn vị', () => {
  it('MANAGER: phạm vi = đơn vị mình là trưởng (manager_user_id), không phải đơn vị mình thuộc về', async () => {
    const { service } = makeService({ roles: ['MANAGER'], ownDept: 'own', managed: ['d1', 'd2'] });
    await expect(service.resolveScope('u1')).resolves.toEqual({
      scope: 'unit',
      departmentId: 'd1',
      departmentIds: ['d1', 'd2'],
    });
  });

  it('MANAGER chưa được gán trưởng đơn vị ⇒ dùng đơn vị mình thuộc về', async () => {
    const { service } = makeService({ roles: ['MANAGER'], ownDept: 'own', managed: [] });
    await expect(service.resolveScope('u1')).resolves.toMatchObject({ scope: 'unit', departmentIds: ['own'] });
  });

  it('EMPLOYEE ⇒ không có phạm vi tổng hợp', async () => {
    const { service } = makeService({ roles: ['EMPLOYEE'], ownDept: 'own', managed: [] });
    await expect(service.resolveScope('u1')).resolves.toMatchObject({ scope: null, departmentIds: [] });
  });

  it('trưởng đơn vị xem được chi tiết người thuộc đơn vị con', async () => {
    const { service, query } = makeService({ roles: ['MANAGER'], ownDept: 'own', managed: ['d1'], targetInScope: true });
    await expect(service.getUserDetail('u1', 'u2')).resolves.toBeDefined();
    const scopeCall = query.mock.calls.find(([sql]) => String(sql).includes('AND department_id IN'));
    expect(scopeCall?.[1]).toEqual(['u2', ['d1']]);
  });

  it('trưởng đơn vị không xem được người ngoài đơn vị', async () => {
    const { service } = makeService({ roles: ['MANAGER'], ownDept: 'own', managed: ['d1'], targetInScope: false });
    await expect(service.getUserDetail('u1', 'u2')).rejects.toBeInstanceOf(ForbiddenException);
  });
});
