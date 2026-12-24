/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call */
import { UelSyncService } from './uel-sync.service.js';

describe('UelSyncService — chức danh BGH', () => {
  it('ghi chức danh theo UEL, không đè chức danh gán tay; điểm chuyên cần do trigger CSDL tính lại', async () => {
    const query = jest.fn().mockResolvedValue([[{ id: 'u1' }], 1]);
    const service: any = Object.create(UelSyncService.prototype);
    service.db = { query };
    await service.syncLeadershipTitle('u1', 'PHO_HIEU_TRUONG');
    expect(query).toHaveBeenCalledTimes(1);
    const [sql, params] = query.mock.calls[0];
    expect(sql).toContain('UPDATE users');
    expect(sql).toContain("leadership_title_source IS DISTINCT FROM 'manual'");
    expect(params).toEqual(['u1', 'PHO_HIEU_TRUONG']);
  });
});
