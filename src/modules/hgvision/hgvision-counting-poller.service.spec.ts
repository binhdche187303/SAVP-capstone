import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { HgvisionCountingPollerService } from './hgvision-counting-poller.service.js';
import type { HgvisionClient } from './hgvision.client.js';
import type { ZonePresenceWriterService } from '../zones/services/zone-presence-writer.service.js';

const ZONE_A = '11111111-1111-4111-8111-111111111111';
const ZONE_B = '22222222-2222-4222-8222-222222222222';
const DEV_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

describe('HgvisionCountingPollerService', () => {
  let client: jest.Mocked<Pick<HgvisionClient, 'listCountingLines' | 'getCountingCounts'>>;
  let dataSource: { query: jest.Mock };
  let writer: jest.Mocked<Pick<ZonePresenceWriterService, 'writeCountEvent'>>;
  let config: ConfigService;

  beforeEach(() => {
    client = {
      listCountingLines: jest.fn(),
      getCountingCounts: jest.fn(),
    };
    dataSource = { query: jest.fn() };
    writer = {
      writeCountEvent: jest.fn().mockResolvedValue({ presenceId: 'p-1' }),
    };
    config = new ConfigService({ CAMERA_PROVIDER: 'hgvision' });
  });

  it('gộp nhiều vạch đếm cùng (zone, device) và ghi count vào zone_presence_events', async () => {
    client.listCountingLines.mockResolvedValue([
      { line_id: 'l1', camera_name: 'Cam-A1' },
      { line_id: 'l2', camera_name: 'Cam-A1' },
      { line_id: 'l3', camera_name: 'Cam-B1' },
    ]);
    client.getCountingCounts
      .mockResolvedValueOnce({ in_count: 5, out_count: 2 })
      .mockResolvedValueOnce({ in_count: 3, out_count: 1 })
      .mockResolvedValueOnce({ in_count: 4, out_count: 0 });

    dataSource.query
      .mockResolvedValueOnce([
        {
          id: DEV_A,
          zone_id: ZONE_A,
          device_code: 'CAM-A1',
          device_name: 'Cam A1',
          camera_name: 'Cam-A1',
        },
      ])
      .mockResolvedValueOnce([
        {
          config_key: 'hgvision.camera_channel_map',
          config_json: { 'Cam-B1': 7 },
        },
        {
          config_key: 'ivss.channel_presence_zone_map',
          config_json: { '7': ZONE_B },
        },
      ]);

    const svc = new HgvisionCountingPollerService(
      client as unknown as HgvisionClient,
      config,
      dataSource as unknown as DataSource,
      writer as unknown as ZonePresenceWriterService,
    );

    const res = await svc.tick(1_700_000_060_000);
    expect(res).toEqual({ written: 2, lines: 3 });
    expect(writer.writeCountEvent).toHaveBeenCalledTimes(2);
    expect(writer.writeCountEvent).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        zoneId: ZONE_A,
        deviceId: DEV_A,
        occupancyCount: 11,
        metadata: expect.objectContaining({
          source: 'hgvision_counting',
          inCount: 8,
          outCount: 3,
          lineIds: ['l1', 'l2'],
        }),
      }),
    );
    expect(writer.writeCountEvent).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        zoneId: ZONE_B,
        deviceId: null,
        occupancyCount: 4,
      }),
    );
  });

  it('vạch đọc counts lỗi thì lượt sau lấy bù từ mốc cũ, không mất cửa sổ', async () => {
    client.listCountingLines.mockResolvedValue([
      { line_id: 'l1', camera_name: 'Cam-A1' },
    ]);
    dataSource.query.mockImplementation((sql: string) =>
      sql.includes('iot_devices')
        ? Promise.resolve([
            { id: DEV_A, zone_id: ZONE_A, device_code: 'Cam-A1', device_name: 'Cam-A1', camera_name: 'Cam-A1' },
          ])
        : Promise.resolve([]),
    );
    const svc = new HgvisionCountingPollerService(
      client as unknown as HgvisionClient,
      config,
      dataSource as unknown as DataSource,
      writer as unknown as ZonePresenceWriterService,
    );

    const t1 = 1_700_000_060; // giây
    client.getCountingCounts.mockResolvedValueOnce({ in_count: 1, out_count: 0 });
    await svc.tick(t1 * 1000);

    // Tick 2: HGVision 502 cho l1 ⇒ không ghi, không tiến mốc.
    client.getCountingCounts.mockRejectedValueOnce(new Error('502'));
    await svc.tick((t1 + 60) * 1000);
    expect(writer.writeCountEvent).toHaveBeenCalledTimes(1);

    // Tick 3: đọc lại từ mốc t1 (gồm cả cửa sổ bị lỗi).
    client.getCountingCounts.mockResolvedValueOnce({ in_count: 4, out_count: 0 });
    await svc.tick((t1 + 120) * 1000);
    expect(client.getCountingCounts).toHaveBeenLastCalledWith('l1', t1, t1 + 120);
    expect(writer.writeCountEvent).toHaveBeenLastCalledWith(
      expect.objectContaining({ occupancyCount: 4, metadata: expect.objectContaining({ windowSec: 120 }) }),
    );
  });

  it('bỏ qua các tick 0 liên tiếp nhưng vẫn ghi khi số đếm rơi từ >0 về 0', async () => {
    client.listCountingLines.mockResolvedValue([
      { line_id: 'l1', camera_name: 'Cam-A1' },
    ]);
    dataSource.query.mockImplementation((sql: string) =>
      sql.includes('iot_devices')
        ? Promise.resolve([
            {
              id: DEV_A,
              zone_id: ZONE_A,
              device_code: 'Cam-A1',
              device_name: 'Cam-A1',
              camera_name: 'Cam-A1',
            },
          ])
        : Promise.resolve([]),
    );

    const svc = new HgvisionCountingPollerService(
      client as unknown as HgvisionClient,
      config,
      dataSource as unknown as DataSource,
      writer as unknown as ZonePresenceWriterService,
    );

    // Tick 1: 0 liên tiếp từ đầu → bỏ qua
    client.getCountingCounts.mockResolvedValueOnce({ in_count: 0, out_count: 0 });
    expect(await svc.tick(1_700_000_060_000)).toEqual({ written: 0, lines: 1 });

    // Tick 2: có 6 lượt → ghi
    client.getCountingCounts.mockResolvedValueOnce({ in_count: 4, out_count: 2 });
    expect(await svc.tick(1_700_000_120_000)).toEqual({ written: 1, lines: 1 });

    // Tick 3: rơi về 0 → ghi 1 lần để cập nhật biểu đồ về 0
    client.getCountingCounts.mockResolvedValueOnce({ in_count: 0, out_count: 0 });
    expect(await svc.tick(1_700_000_180_000)).toEqual({ written: 1, lines: 1 });

    // Tick 4: vẫn 0 → bỏ qua
    client.getCountingCounts.mockResolvedValueOnce({ in_count: 0, out_count: 0 });
    expect(await svc.tick(1_700_000_240_000)).toEqual({ written: 0, lines: 1 });
  });

  it('không ném lỗi ra ngoài khi HGVision API gặp sự cố', async () => {
    client.listCountingLines.mockRejectedValue(new Error('timeout'));
    const svc = new HgvisionCountingPollerService(
      client as unknown as HgvisionClient,
      config,
      dataSource as unknown as DataSource,
      writer as unknown as ZonePresenceWriterService,
    );
    expect(await svc.tick(1_700_000_060_000)).toEqual({ written: 0, lines: 0 });
  });

  it('khớp tên camera HGVision khác dấu/khoảng trắng và báo vạch chưa gắn khu vực', async () => {
    client.listCountingLines.mockResolvedValue([
      { line_id: 'l1', line_name: 'Cửa A', camera_name: '  Hành  lang Tầng 5 ' },
      { line_id: 'l2', camera_name: 'Cam lạ' },
    ]);
    client.getCountingCounts.mockResolvedValue({ in_count: 2, out_count: 1 });
    dataSource.query
      .mockResolvedValueOnce([
        {
          id: DEV_A,
          zone_id: ZONE_A,
          device_code: 'CAM-T5',
          device_name: 'Camera T5',
          camera_name: 'Hanh lang tang 5',
        },
      ])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: ZONE_A, zone_name: 'Tòa A – Tầng 5' }]);

    const svc = new HgvisionCountingPollerService(
      client as unknown as HgvisionClient,
      config,
      dataSource as unknown as DataSource,
      writer as unknown as ZonePresenceWriterService,
    );
    svc.onModuleInit();
    svc.onModuleDestroy();

    const res = await svc.tick(1_700_000_060_000);
    expect(res).toEqual({ written: 1, lines: 2 });
    expect(writer.writeCountEvent).toHaveBeenCalledWith(
      expect.objectContaining({ zoneId: ZONE_A, deviceId: DEV_A, occupancyCount: 3 }),
    );
    expect(client.getCountingCounts).toHaveBeenCalledTimes(1);

    const status = svc.getStatus();
    expect(status.enabled).toBe(true);
    expect(status.lastError).toBeNull();
    expect(status.lines).toEqual([
      expect.objectContaining({
        lineId: 'l1', lineName: 'Cửa A', mapped: true, zoneId: ZONE_A,
        zoneName: 'Tòa A – Tầng 5', lastIn: 2, lastOut: 1, readError: false,
      }),
      expect.objectContaining({
        lineId: 'l2', cameraName: 'Cam lạ', mapped: false, zoneId: null, lastIn: null,
      }),
    ]);
  });

  it('ghi lỗi gần nhất vào tình trạng khi HGVision từ chối (VD thiếu quyền counting:read)', async () => {
    client.listCountingLines.mockRejectedValue(new Error('HGVision 403 insufficient_scope counting:read'));
    const svc = new HgvisionCountingPollerService(
      client as unknown as HgvisionClient,
      config,
      dataSource as unknown as DataSource,
      writer as unknown as ZonePresenceWriterService,
    );
    await svc.tick(1_700_000_060_000);
    expect(svc.getStatus().lastError).toContain('counting:read');
  });
});
