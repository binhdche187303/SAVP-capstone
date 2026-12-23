import { QueryRunner } from 'typeorm';
import { CreateMeetingLiveShares20261223000002 } from '../../database/migrations/20261223000002-CreateMeetingLiveShares.js';

const run = async (direction: 'up' | 'down') => {
  const query = jest.fn<Promise<unknown[]>, [string, unknown[]?]>(() =>
    Promise.resolve([]),
  );
  await new CreateMeetingLiveShares20261223000002()[direction]({
    query,
  } as unknown as QueryRunner);
  return query.mock.calls.map(([sql, params]) => ({
    sql: sql.replace(/\s+/g, ' ').trim(),
    params,
  }));
};

describe('CreateMeetingLiveShares migration', () => {
  it('up: tạo đủ 3 bảng', async () => {
    const sql = (await run('up')).map((c) => c.sql).join('\n');
    for (const table of [
      'meeting_live_shares',
      'meeting_live_share_users',
      'meeting_live_views',
    ]) {
      expect(sql).toContain(`CREATE TABLE ${table} (`);
    }
  });

  it('up: chỉ cấp meeting.live.manage cho BUSINESS_ADMIN', async () => {
    const grants = (await run('up')).filter((c) =>
      c.sql.startsWith('INSERT INTO role_permissions'),
    );
    expect(grants).toHaveLength(1);
    expect(grants[0].params).toEqual(['meeting.live.manage', 'BUSINESS_ADMIN']);
  });

  it('down: gỡ quyền rồi xóa bảng con trước bảng cha', async () => {
    const calls = (await run('down')).map((c) => c.sql);
    expect(calls[0]).toMatch(/^DELETE FROM role_permissions/);
    expect(calls[1]).toMatch(/^DELETE FROM permissions/);
    expect(calls.slice(2)).toEqual([
      'DROP TABLE IF EXISTS meeting_live_views',
      'DROP TABLE IF EXISTS meeting_live_share_users',
      'DROP TABLE IF EXISTS meeting_live_shares',
    ]);
  });
});
