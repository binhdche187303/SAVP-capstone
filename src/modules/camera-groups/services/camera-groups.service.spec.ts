import { CameraGroupsService } from './camera-groups.service.js';

describe('CameraGroupsService', () => {
  it('danh sách nhóm kèm các khu vực của nhóm và của camera trong nhóm', async () => {
    const query = jest.fn().mockResolvedValue([{ id: 'g1', zone_ids: ['z1', 'z2'] }]);
    const service = new CameraGroupsService({ query } as never, {} as never);
    await expect(service.list()).resolves.toEqual([{ id: 'g1', zone_ids: ['z1', 'z2'] }]);
    const sql = query.mock.calls[0][0] as string;
    expect(sql).toContain('AS zone_ids');
    expect(sql).toContain('d.zone_id');
  });
});
