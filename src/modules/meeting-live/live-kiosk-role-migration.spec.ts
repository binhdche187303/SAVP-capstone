import { QueryRunner } from 'typeorm';
import { MoveLiveAndKioskToSystemAdmin20261223000006 } from '../../database/migrations/20261223000006-MoveLiveAndKioskToSystemAdmin.js';
import { SYSTEM_ADMIN_ONLY_PERMISSIONS } from '../accounts/constants/system-admin-only-permissions.constant.js';

const run = async (direction: 'up' | 'down') => {
  const query = jest.fn<Promise<unknown[]>, [string, unknown[]?]>(() =>
    Promise.resolve([]),
  );
  await new MoveLiveAndKioskToSystemAdmin20261223000006()[direction]({
    query,
  } as unknown as QueryRunner);
  return query.mock.calls.map(([sql, params]) => ({
    sql: sql.replace(/\s+/g, ' ').trim(),
    params,
  }));
};
const CODES = ['meeting.live.manage', 'attendance.kiosk.manage'];

describe('MoveLiveAndKioskToSystemAdmin migration', () => {
  it('up: gỡ hai quyền khỏi mọi vai trò khác rồi cấp cho SYSTEM_ADMIN', async () => {
    const calls = await run('up');
    expect(calls).toHaveLength(2);
    expect(calls[0].sql).toMatch(/^DELETE FROM role_permissions/);
    expect(calls[0].sql).toContain('role_code <> $2');
    expect(calls[1].sql).toMatch(/^INSERT INTO role_permissions/);
    for (const c of calls) expect(c.params).toEqual([CODES, 'SYSTEM_ADMIN']);
  });

  it('down: trả lại đúng cho BUSINESS_ADMIN', async () => {
    const calls = await run('down');
    expect(calls).toHaveLength(2);
    for (const c of calls) expect(c.params).toEqual([CODES, 'BUSINESS_ADMIN']);
  });

  it('khóa cấp quyền dùng đúng hai quyền này', () => {
    expect([...SYSTEM_ADMIN_ONLY_PERMISSIONS].sort()).toEqual(
      [...CODES].sort(),
    );
  });
});
