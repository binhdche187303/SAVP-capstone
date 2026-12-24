import type { DataSource } from 'typeorm';
import { insertAttendanceOnce } from './insert-attendance-once.util.js';

const at = new Date('2026-12-24T01:07:00Z');
const run = async (insertRows: { id: string }[]) => {
  const query = jest.fn<Promise<unknown[]>, [string, unknown[]]>((sql) =>
    Promise.resolve(sql.includes('INSERT') ? insertRows : []),
  );
  const outside = jest.fn();
  const ds = {
    manager: { query: outside },
    transaction: (cb: (m: { query: typeof query }) => unknown) => cb({ query }),
  };
  const id = await insertAttendanceOnce(ds as unknown as DataSource, {
    meetingId: 'm1',
    userId: 'u1',
    method: 'kiosk',
    at,
    isLate: true,
    lateMinutes: 7,
  });
  return { id, calls: query.mock.calls, outside };
};

describe('insertAttendanceOnce', () => {
  it('khóa theo cuộc họp + người ở câu riêng, rồi mới chèn, trong cùng giao dịch', async () => {
    const { id, calls, outside } = await run([{ id: 'rec' }]);
    expect(id).toBe('rec');
    expect(calls).toHaveLength(2);
    expect(calls[0][0]).toContain('pg_advisory_xact_lock');
    expect(calls[0][1]).toEqual(['m1:u1']);
    expect(calls[1][0]).toContain('NOT EXISTS');
    expect(calls[1][1]).toEqual(['m1', 'u1', at, true, 7, 'late', at, 'kiosk']);
    expect(outside).not.toHaveBeenCalled();
  });

  it('bản ghi đã hủy: camera chỉ ghi lại khi bản bị hủy là ghi tay; máy điểm danh luôn ghi lại', async () => {
    const { calls } = await run([{ id: 'rec' }]);
    expect(calls[1][0]).toMatch(
      /attendance_status <> 'invalidated'\s+OR \(\$8::varchar <> 'kiosk' AND attendance_source <> 'manual'\)/,
    );
  });

  it('đã có bản ghi → null', async () => {
    expect((await run([])).id).toBeNull();
  });
});
