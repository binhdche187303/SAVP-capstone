/* eslint-disable @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-explicit-any */
import { ChannelMapConfigService } from './channel-map-config.service.js';

// Khu vực/phòng bị xóa mà bản đồ kênh camera vẫn trỏ tới: màn cấu hình hiện mã khó hiểu, và mỗi lần lưu
// máy chủ soát lại CẢ bản đồ nên sửa kênh 3 cũng bị từ chối vì kênh 4 còn hỏng.
const OLD = '9a3aaedf-9bcd-4092-998a-69fdd159a0d0';
const GONE = 'd34abd0e-ced5-4b64-b1cc-8cdaace14f49';
const LIVE = '22222222-2222-2222-2222-222222222222';
const KEY = 'ivss.channel_presence_zone_map';

function setup(stored: Record<string, string>) {
  const query = jest.fn((sql: string, params: any[]): Promise<any[]> => {
    if (sql.includes('config_value, config_json'))
      return Promise.resolve([{ config_key: KEY, config_value: null, config_json: stored, updated_at: new Date() }]);
    if (sql.includes('FROM system_configs'))
      return Promise.resolve(params[0] === KEY ? [{ config_json: stored }] : []);
    if (sql.includes('AS deleted_name'))
      return Promise.resolve([
        { id: OLD, deleted_name: 'Hành lang cũ' },
        { id: GONE, deleted_name: null },
      ]);
    return Promise.resolve([LIVE].filter((id) => params[0].includes(id)).map((id) => ({ id })));
  });
  const em = {
    query: jest.fn((sql: string, params: any[]) =>
      Promise.resolve(
        sql.includes('INSERT INTO')
          ? [{ config_key: KEY, config_value: null, config_json: JSON.parse(params[2]), updated_at: new Date() }]
          : [],
      ),
    ),
  };
  const service = new ChannelMapConfigService(
    { manager: { query }, transaction: (cb: any) => cb(em) } as any,
    { logEntityChange: jest.fn() } as any,
  );
  return { service, query };
}

describe('Bản đồ kênh trỏ tới khu vực đã xóa', () => {
  it('danh sách kèm tên cũ của khu vực đã xóa; không còn dấu vết thì null', async () => {
    const { service } = setup({ '3': OLD, '5': GONE, '6': LIVE });
    const item = (await service.list()).find((i) => i.key === KEY)!;
    expect(item.missing).toEqual({ [OLD]: 'Hành lang cũ', [GONE]: null });
  });

  it('sửa một kênh không bị chặn vì kênh khác còn trỏ tới khu vực đã xóa', async () => {
    const { service } = setup({ '3': OLD, '5': GONE });
    const saved = await service.upsert(KEY, { '3': LIVE, '5': GONE }, 'u1');
    expect(saved.value).toEqual({ '3': LIVE, '5': GONE });
  });

  it('vẫn từ chối gán MỚI một kênh vào khu vực đã xóa, kể cả khi kênh khác đang trỏ tới đó', async () => {
    const { service } = setup({ '3': OLD });
    await expect(service.upsert(KEY, { '3': OLD, '7': OLD }, 'u1')).rejects.toMatchObject({
      response: { error: { code: 'CHANNEL_MAP_ENTITY_NOT_FOUND', details: { field: 'value.7' } } },
    });
  });
});
