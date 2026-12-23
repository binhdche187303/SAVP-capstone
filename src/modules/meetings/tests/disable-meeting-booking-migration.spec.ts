import { QueryRunner } from 'typeorm';
import { DisableMeetingBookingPermission20261223000001 } from '../../../database/migrations/20261223000001-DisableMeetingBookingPermission';

const BACKUP_KEY = 'backup.meeting_create_roles';

const run = async (
  direction: 'up' | 'down',
  answer: (sql: string) => unknown[] = () => [],
) => {
  const query = jest.fn<Promise<unknown[]>, [string, unknown[]?]>((sql) =>
    Promise.resolve(answer(sql)),
  );
  await new DisableMeetingBookingPermission20261223000001()[direction]({
    query,
  } as unknown as QueryRunner);
  return query.mock.calls.map(([sql, params]) => ({
    sql: sql.replace(/\s+/g, ' ').trim(),
    params,
  }));
};

describe('DisableMeetingBookingPermission migration', () => {
  it('up: lưu vai trò đang có quyền trước khi gỡ', async () => {
    const calls = await run('up');
    const backup = calls.findIndex((c) =>
      c.sql.startsWith('INSERT INTO system_configs'),
    );
    const revoke = calls.findIndex((c) =>
      c.sql.startsWith('DELETE FROM role_permissions'),
    );
    expect(backup).toBeGreaterThanOrEqual(0);
    expect(revoke).toBeGreaterThan(backup);
    expect(calls[backup].params).toEqual([BACKUP_KEY, 'meeting.create']);
  });

  it('up: gỡ khỏi MỌI vai trò (kể cả vai trò tự tạo) và tắt quyền', async () => {
    const calls = await run('up');
    const revoke = calls.find((c) =>
      c.sql.startsWith('DELETE FROM role_permissions'),
    )!;
    expect(revoke.sql).not.toContain('role_code');
    expect(revoke.params).toEqual(['meeting.create']);
    const off = calls.find((c) => c.sql.startsWith('UPDATE permissions'))!;
    expect(off.sql).toContain('is_active = false');
    expect(off.params).toEqual(['meeting.create']);
  });

  it('down: bật lại quyền, trả đúng vai trò đã lưu rồi xoá bản lưu', async () => {
    const calls = await run('down');
    expect(calls[0].sql).toContain('is_active = true');
    expect(calls[1].sql).toContain('INSERT INTO role_permissions');
    expect(calls[1].params).toEqual([BACKUP_KEY, 'meeting.create']);
    expect(calls[2].sql).toContain('DELETE FROM system_configs');
    expect(calls[2].params).toEqual([BACKUP_KEY]);
  });
});
