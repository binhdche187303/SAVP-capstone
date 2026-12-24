/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call */
import { UelSyncService } from './uel-sync.service.js';

describe('UelSyncService — chức danh BGH và điểm chuyên cần', () => {
  const run = async (changedRows: Array<{ id: string }>) => {
    // TypeORM trả [dòng, số dòng] cho UPDATE … RETURNING.
    const query = jest.fn().mockResolvedValue([changedRows, changedRows.length]);
    const service: any = Object.create(UelSyncService.prototype);
    service.db = { query };
    await service.syncLeadershipTitle('u1', 'HIEU_TRUONG');
    return query.mock.calls.filter(([sql]: [string]) => sql.includes('UPDATE attendance_records'));
  };

  it('mới thành Hiệu trưởng → tính lại điểm chuyên cần', async () => {
    expect(await run([{ id: 'u1' }])).toHaveLength(1);
  });

  it('chức danh không đổi hoặc gán tay → không đụng điểm chuyên cần', async () => {
    expect(await run([])).toHaveLength(0);
  });
});
