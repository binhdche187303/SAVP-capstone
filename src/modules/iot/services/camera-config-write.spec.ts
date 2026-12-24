/* eslint-disable @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access */
import { IoTDeviceType } from '../entities/iot-device.entity.js';
import { CameraSettingsService } from './camera-settings.service.js';
import { IotDevicesService } from './iot-devices.service.js';

/**
 * Các chỗ ghi cấu hình camera bằng UPDATE … RETURNING. Mock trả đúng hình dạng TypeORM + Postgres
 * ([dòng, số dòng]): trả mảng dòng trần thì lỗi "0 dòng vẫn có length 2" không lộ ra.
 */
describe('ghi cấu hình camera khi UPDATE không khớp dòng nào', () => {
  const setup = (configs: Record<string, Record<string, unknown>>) => {
    const inserts: Record<string, unknown> = {};
    const device = {
      id: 'dev-1',
      deviceCode: 'CAM-1',
      deviceName: 'Camera 1',
      deviceType: IoTDeviceType.IP_CAMERA,
      roomId: 'room-1',
      zoneId: null,
      metadataJson: { source: 'hgvision' },
    };
    const query = jest.fn((sql: string, params: string[]) => {
      if (/^\s*UPDATE system_configs/.test(sql)) {
        return Promise.resolve(configs[params[0]] ? [[{ config_key: params[0] }], 1] : [[], 0]);
      }
      if (/^\s*INSERT INTO system_configs/.test(sql)) {
        inserts[params[0]] = JSON.parse(params[1]);
        return Promise.resolve([]);
      }
      const json = configs[params?.[0]];
      return Promise.resolve(json ? [{ config_json: json }] : []);
    });
    const ds = { query, manager: { query, find: jest.fn().mockResolvedValue([device]) } };
    const service = new IotDevicesService(ds as any, {} as any, {} as any, { get: jest.fn() } as any);
    return { service, device, inserts };
  };

  it('gán phòng cho camera trên server mới → tạo dòng bản đồ kênh và bản đồ phòng', async () => {
    const { service, device, inserts } = setup({});
    await (service as any).syncCameraChannel(device);
    expect(inserts).toEqual({
      'hgvision.camera_channel_map': { 'CAM-1': 101 },
      'ivss.channel_room_map': { '101': 'room-1' },
    });
  });

  it('gán khu vực khi chưa có bản đồ khu vực → tạo dòng mới', async () => {
    const { service, inserts } = setup({ 'hgvision.camera_channel_map': { 'CAM-1': 101 } });
    await service.syncCameraChannelZone(['dev-1'], 'zone-1');
    expect(inserts).toEqual({ 'ivss.channel_presence_zone_map': { '101': 'zone-1' } });
  });

  it('đã có dòng cấu hình → chỉ cập nhật, không tạo thêm', async () => {
    const { service, inserts } = setup({
      'hgvision.camera_channel_map': { 'CAM-1': 101 },
      'ivss.channel_presence_zone_map': { '102': 'zone-2' },
    });
    await service.syncCameraChannelZone(['dev-1'], 'zone-1');
    expect(inserts).toEqual({});
  });

  it.each([0, 1, 3])('xóa vị trí camera trên sơ đồ: báo đúng %i camera', async (n) => {
    const rows = Array.from({ length: n }, (_, i) => ({ id: `d${i}` }));
    const ds = { query: jest.fn().mockResolvedValue([rows, n]) };
    const service = new CameraSettingsService(ds as any, {} as any);
    await expect(service.saveLayout(null, { reset: true, floorKey: 'A-1' } as any)).resolves.toEqual({ updated: n });
  });
});
