import { ReportCenterService } from './report-center.service.js';

describe('danh sách chọn của báo cáo', () => {
  it('phòng kèm tòa nhà để ô Phòng đi theo ô Tòa nhà', async () => {
    const dataSource = {
      query: jest.fn((sql: string) =>
        Promise.resolve(
          sql.includes('FROM rooms')
            ? [
                { id: 'r1', name: 'A102', site_name: 'A' },
                { id: 'r2', name: 'Phòng lẻ', site_name: null },
              ]
            : [],
        ),
      ),
    };
    const scope = { resolve: jest.fn().mockResolvedValue({ unrestricted: true }) };
    const service = new ReportCenterService(dataSource as never, scope as never, {} as never, {} as never, []);
    const { rooms, buildings } = await service.lookups('u1');
    expect(buildings).toEqual([{ id: 'A', name: 'Tòa A' }]);
    expect(rooms).toEqual([
      { id: 'r1', name: 'A102', building: 'A' },
      { id: 'r2', name: 'Phòng lẻ', building: null },
    ]);
  });
});
