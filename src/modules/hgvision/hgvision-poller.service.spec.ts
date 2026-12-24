import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { HgvisionClient, HgvisionHistoryObject } from './hgvision.client';
import { HgvisionPollerService } from './hgvision-poller.service';

describe('HgvisionPollerService', () => {
  const face = (id: string, camera = 'Phong C401'): HgvisionHistoryObject => ({
    object_id: id,
    camera_id: camera,
    face_ident_text: 'EMP001',
    face_image_path: 'FACE_IMAGE/x.jpg',
    first_timestamp: Math.floor(Date.now() / 1000) - 5,
    confidence: 0.9,
  });

  let controlListRows: unknown[] = [];
  let searchHistory: jest.Mock;
  let fetchImageBase64: jest.Mock;
  let getObjectTrajectory: jest.Mock;
  let onFaceEvent: jest.Mock;
  let onVehicleEvent: jest.Mock;
  let provider: string;
  let replay: string;
  let service: HgvisionPollerService;
  let watchlist: {
    checkPersonWatchlist: jest.Mock;
    checkPersonControlEntry: jest.Mock;
  };

  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    searchHistory = jest.fn();
    controlListRows = [];
    fetchImageBase64 = jest.fn().mockResolvedValue('QUJD');
    getObjectTrajectory = jest.fn().mockResolvedValue({
      points: [0, 1, 2, 3, 4].map((k) => ({ timestamp: k, x: 0, y: 100 + 40 * k, w: 50 + 20 * k, h: 50 + 20 * k })),
    });
    onFaceEvent = jest.fn().mockResolvedValue(undefined);
    onVehicleEvent = jest.fn().mockResolvedValue(undefined);
    provider = 'hgvision';
    replay = 'false';
    watchlist = {
      checkPersonWatchlist: jest.fn().mockResolvedValue(undefined),
      checkPersonControlEntry: jest.fn().mockResolvedValue(undefined),
    };
    const config = {
      get: jest.fn((key: string, def?: unknown) =>
        key === 'CAMERA_PROVIDER'
          ? provider
          : key === 'HGVISION_REPLAY_HISTORY_ENABLED'
            ? replay
            : def,
      ),
    } as unknown as ConfigService;
    const dataSource = {
      manager: {
        query: jest.fn((sql: string) =>
          Promise.resolve(
            sql.includes('vehicle_control_list')
              ? controlListRows
              : sql.includes('device_user_mappings')
                ? [{ user_id: 'u-emp' }]
                : sql.includes('FROM iot_devices')
                  ? [] // camera chưa ánh xạ không khớp thiết bị nào → vẫn bỏ
                  : [{ config_json: { 'Phong C401': 3 } }],
          ),
        ),
      },
    } as unknown as DataSource;
    service = new HgvisionPollerService(
      { searchHistory, fetchImageBase64, getObjectTrajectory } as unknown as HgvisionClient,
      { onFaceEvent },
      { onVehicleEvent },
      dataSource,
      config,
      watchlist as any,
    );
  });

  describe('hướng đi của xe', () => {
    const seen = async (object_type: string) => {
      searchHistory.mockResolvedValue({
        total: 1, page: 1, page_size: 100,
        data: [{ object_id: 'xe 1', camera_id: 'Phong C401', object_type, lp_text: '51A00001',
          first_timestamp: Math.floor(Date.now() / 1000) - 5 }],
      });
      service.onModuleInit();
      await service.tick();
      return onVehicleEvent.mock.calls[0][0];
    };

    it('ô tô: đọc quỹ đạo HGVision, chỉ khi cần tới', async () => {
      const e = await seen('car');
      expect(e.hgObjectId).toBe('xe 1');
      expect(getObjectTrajectory).not.toHaveBeenCalled();
      expect(await e.readHeading()).toBe('toward');
      expect(getObjectTrajectory).toHaveBeenCalledWith('xe 1', 'Phong C401');
    });

    it('xe máy chỉ có biển sau: luôn là đi xa, không cần quỹ đạo', async () => {
      expect(await (await seen('motorbike')).readHeading()).toBe('away');
      expect(getObjectTrajectory).not.toHaveBeenCalled();
    });

    it('HGVision không có quỹ đạo: không rõ', async () => {
      const e = await seen('car');
      getObjectTrajectory.mockRejectedValue(new Error('404'));
      expect(await e.readHeading()).toBeNull();
    });
  });

  afterEach(() => {
    service.onModuleDestroy();
    jest.useRealTimers();
  });

  it('CAMERA_PROVIDER=ivss → không bật poller', () => {
    provider = 'ivss';
    service.onModuleInit();
    jest.advanceTimersByTime(60_000);
    expect(searchHistory).not.toHaveBeenCalled();
  });

  it('đẩy sự kiện đã ánh xạ vào handler, bỏ camera chưa ánh xạ', async () => {
    searchHistory.mockResolvedValue({
      total: 2,
      page: 1,
      page_size: 100,
      data: [face('a'), face('b', 'Cong sau')],
    });

    service.onModuleInit();
    await service.tick();

    expect(searchHistory).toHaveBeenCalledWith(
      expect.objectContaining({ page: 1 }),
    );
    expect(onFaceEvent).toHaveBeenCalledTimes(1);
    expect(onFaceEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        channelId: 3,
        personUid: 'EMP001',
        imageBase64: 'QUJD',
      }),
    );
    expect(fetchImageBase64).toHaveBeenCalledWith('FACE_IMAGE/x.jpg');
  });

  it('camera chưa ánh xạ nhưng khớp thiết bị đã khai báo → tự cấp kênh và gắn khu vực', async () => {
    const writes: Array<[string, unknown]> = [];
    const ds = {
      manager: {
        query: jest.fn((sql: string, params?: unknown[]) => {
          if (sql.includes('FROM iot_devices')) {
            return Promise.resolve([{ room_id: null, zone_id: 'zone-elevator' }]);
          }
          if (sql.startsWith('UPDATE system_configs')) {
            writes.push([params![0] as string, JSON.parse(params![1] as string)]);
            return Promise.resolve([[{ config_key: params![0] }], 1]);
          }
          if (sql.includes('device_user_mappings')) return Promise.resolve([{ user_id: 'u-emp' }]);
          if (sql.includes('config_key = $1')) return Promise.resolve([{ config_json: {} }]);
          return Promise.resolve([{ config_json: { 'Phong C401': 3 } }]);
        }),
      },
    } as unknown as DataSource;
    const svc = new HgvisionPollerService(
      { searchHistory, fetchImageBase64 } as unknown as HgvisionClient,
      { onFaceEvent },
      { onVehicleEvent },
      ds,
      { get: (k: string, d?: unknown) => (k === 'CAMERA_PROVIDER' ? 'hgvision' : d) } as unknown as ConfigService,
      watchlist as any,
    );
    searchHistory.mockResolvedValue({
      total: 1, page: 1, page_size: 100,
      data: [face('tm', 'Camera thang máy giữa tòa A - 1')],
    });
    await svc.tick();
    svc.onModuleDestroy();

    expect(onFaceEvent).toHaveBeenCalledWith(expect.objectContaining({ channelId: 101 }));
    expect(writes).toEqual(
      expect.arrayContaining([
        ['hgvision.camera_channel_map', { 'Phong C401': 3, 'Camera thang máy giữa tòa A - 1': 101 }],
        ['ivss.channel_presence_zone_map', { '101': 'zone-elevator' }],
      ]),
    );
  });

  it('server mới chưa có dòng cấu hình kênh → tạo dòng mới, không mất kênh vừa cấp', async () => {
    const inserts: Array<[string, unknown]> = [];
    const ds = {
      manager: {
        query: jest.fn((sql: string, params?: unknown[]) => {
          if (sql.includes('FROM iot_devices')) {
            return Promise.resolve([{ room_id: null, zone_id: 'zone-elevator' }]);
          }
          // TypeORM trả [dòng, số dòng]: không có dòng nào khớp để cập nhật.
          if (sql.startsWith('UPDATE system_configs')) return Promise.resolve([[], 0]);
          if (sql.includes('INSERT INTO system_configs')) {
            inserts.push([params![0] as string, JSON.parse(params![1] as string)]);
          }
          return Promise.resolve([]);
        }),
      },
    } as unknown as DataSource;
    const svc = new HgvisionPollerService(
      { searchHistory, fetchImageBase64 } as unknown as HgvisionClient,
      { onFaceEvent },
      { onVehicleEvent },
      ds,
      { get: (k: string, d?: unknown) => (k === 'CAMERA_PROVIDER' ? 'hgvision' : d) } as unknown as ConfigService,
      watchlist as any,
    );
    searchHistory.mockResolvedValue({ total: 1, page: 1, page_size: 100, data: [face('tm', 'Cam moi')] });
    await svc.tick();
    svc.onModuleDestroy();

    expect(inserts).toEqual([
      ['hgvision.camera_channel_map', { 'Cam moi': 101 }],
      ['ivss.channel_presence_zone_map', { '101': 'zone-elevator' }],
    ]);
  });

  it('không xử lý lại object_id đã thấy ở lượt poll trước (cửa sổ overlap)', async () => {
    const res = { total: 1, page: 1, page_size: 100, data: [face('a')] };
    searchHistory.mockResolvedValue(res);

    service.onModuleInit();
    await service.tick();
    await service.tick();

    expect(onFaceEvent).toHaveBeenCalledTimes(1);
  });

  it('phân trang tới hết total', async () => {
    const full = Array.from({ length: 100 }, (_, i) => face(`p1-${i}`));
    searchHistory
      .mockResolvedValueOnce({
        total: 101,
        page: 1,
        page_size: 100,
        data: full,
      })
      .mockResolvedValueOnce({
        total: 101,
        page: 2,
        page_size: 100,
        data: [face('p2')],
      });

    service.onModuleInit();
    await service.tick();

    // Chỉ đếm các trang của ĐOẠN đầu tiên (các đoạn sau của backlog không thuộc phạm vi test này).
    const firstStart = searchHistory.mock.calls[0][0].startTime;
    expect(
      searchHistory.mock.calls.filter((c) => c[0].startTime === firstStart),
    ).toHaveLength(2);
    expect(onFaceEvent).toHaveBeenCalledTimes(101);
  });

  it('server tự giới hạn page_size nhỏ hơn yêu cầu → vẫn lấy đủ', async () => {
    searchHistory
      .mockResolvedValueOnce({
        total: 3,
        page: 1,
        page_size: 2,
        data: [face('s1'), face('s2')],
      })
      .mockResolvedValueOnce({
        total: 3,
        page: 2,
        page_size: 2,
        data: [face('s3')],
      });

    service.onModuleInit();
    await service.tick();

    // Chỉ đếm các trang của ĐOẠN đầu tiên (các đoạn sau của backlog không thuộc phạm vi test này).
    const firstStart = searchHistory.mock.calls[0][0].startTime;
    expect(
      searchHistory.mock.calls.filter((c) => c[0].startTime === firstStart),
    ).toHaveLength(2);
    expect(onFaceEvent).toHaveBeenCalledTimes(3);
  });

  it('HGVision lỗi / handler lỗi → không ném ra ngoài', async () => {
    searchHistory.mockRejectedValueOnce(new Error('down'));
    service.onModuleInit();
    await expect(service.tick()).resolves.toBeUndefined();

    searchHistory.mockResolvedValueOnce({
      total: 1,
      page: 1,
      page_size: 100,
      data: [face('z')],
    });
    onFaceEvent.mockRejectedValueOnce(new Error('db'));
    await expect(service.tick()).resolves.toBeUndefined();
  });

  it('sự kiện có biển số → đẩy vào vehicle handler (biển đã chuẩn hóa)', async () => {
    searchHistory.mockResolvedValue({
      total: 1,
      page: 1,
      page_size: 100,
      data: [
        {
          object_id: 'v1',
          camera_id: 'Phong C401',
          object_type: 'car',
          lp_text: '30a-123.45',
          object_image_path: 'OBJECT_IMAGE/1/v1.jpg',
          first_timestamp: Math.floor(Date.now() / 1000) - 5,
        },
      ],
    });
    service.onModuleInit();
    await service.tick();
    expect(onFaceEvent).not.toHaveBeenCalled();
    expect(onVehicleEvent).toHaveBeenCalledTimes(1);
    expect(onVehicleEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        plateRaw: '30a-123.45',
        channelId: 3,
        remoteImagePath: 'OBJECT_IMAGE/1/v1.jpg',
      }),
    );
    // Biển thường: chỉ lưu đường dẫn, KHÔNG tải ảnh.
    expect(fetchImageBase64).not.toHaveBeenCalled();
  });

  it('HGVISION_REPLAY_HISTORY_ENABLED=true → sự kiện xe cũng giữ giờ gốc (allowHistorical)', async () => {
    replay = 'true';
    searchHistory.mockResolvedValue({
      total: 1, page: 1, page_size: 100,
      data: [{ object_id: 'v-old', camera_id: 'Phong C401', lp_text: '77E122305',
        first_timestamp: Math.floor(Date.now() / 1000) - 5 }],
    });
    service.onModuleInit();
    await service.tick();
    expect(onVehicleEvent).toHaveBeenCalledWith(
      expect.objectContaining({ allowHistorical: true }),
    );
  });

  it('biển trong control-list → vẫn tải ảnh về làm bằng chứng', async () => {
    controlListRows = [{ '?column?': 1 }];
    searchHistory.mockResolvedValue({
      total: 1,
      page: 1,
      page_size: 100,
      data: [
        {
          object_id: 'v2',
          camera_id: 'Phong C401',
          lp_text: '30A12345',
          object_image_path: 'OBJECT_IMAGE/1/v2.jpg',
          lp_image_path: 'LP_IMAGE/1/v2.jpg',
          first_timestamp: Math.floor(Date.now() / 1000) - 5,
        },
      ],
    });
    service.onModuleInit();
    await service.tick();
    expect(fetchImageBase64).toHaveBeenCalledWith('OBJECT_IMAGE/1/v2.jpg');
    expect(onVehicleEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        imageBase64: 'QUJD',
        remotePlateImagePath: 'LP_IMAGE/1/v2.jpg',
      }),
    );
  });

  it('backlog dài (khởi động lại, lookback 12h) → quét từng đoạn 5 phút từ CŨ tới MỚI, không nhảy cóc', async () => {
    searchHistory.mockResolvedValue({ total: 0, page: 1, page_size: 100, data: [] });
    service.onModuleInit();
    const start = Math.floor(Date.now() / 1000) - 43200;

    await service.tick();
    const calls = searchHistory.mock.calls.map((c) => c[0]);
    expect(calls[0]).toMatchObject({ startTime: start, endTime: start + 300 });
    // Đoạn sau nối tiếp đoạn trước (chừa overlap 30s), KHÔNG nhảy tới "bây giờ".
    expect(calls[1]).toMatchObject({ startTime: start + 270, endTime: start + 570 });
    // Mỗi lượt tối đa 12 đoạn (1 giờ) để lượt sau còn chạy quét bù.
    expect(calls).toHaveLength(12);

    await service.tick();
    expect(searchHistory.mock.calls[12][0].startTime).toBe(start + 12 * 270);
  });

  describe('quét bù định danh muộn (reconcile)', () => {
    const page = (data: HgvisionHistoryObject[]) => ({
      total: data.length,
      page: 1,
      page_size: 100,
      data,
    });
    const nowSec = () => Math.floor(Date.now() / 1000);

    it('HGVision định danh mặt SAU khi cursor đã qua → lượt quét bù vẫn ghi nhận', async () => {
      const firstTs = nowSec() - 120;
      const anon: HgvisionHistoryObject = {
        object_id: 'late',
        camera_id: 'Phong C401',
        object_type: 'pedestrian',
        object_image_path: 'OBJECT_IMAGE/late.jpg',
        first_timestamp: firstTs,
      };
      searchHistory.mockResolvedValueOnce(page([anon]));
      service.onModuleInit();
      await service.tick();
      expect(onFaceEvent).toHaveBeenLastCalledWith(
        expect.objectContaining({ personUid: undefined }),
      );

      // Poll chính chỉ lùi 30s nên không còn thấy object; quét bù (15 phút) thấy nó đã có tên.
      jest.setSystemTime(Date.now() + 61_000);
      searchHistory.mockImplementation((q: { startTime: number }) =>
        Promise.resolve(
          q.startTime <= firstTs
            ? page([{ ...anon, face_ident_text: '14.229' }])
            : page([]),
        ),
      );
      await service.tick();

      expect(onFaceEvent).toHaveBeenLastCalledWith(
        expect.objectContaining({ personUid: '14.229' }),
      );
    });

    it('biển số đọc muộn cũng được quét bù', async () => {
      const firstTs = nowSec() - 300;
      const moto: HgvisionHistoryObject = {
        object_id: 'moto',
        camera_id: 'Phong C401',
        object_type: 'motorcycle',
        first_timestamp: firstTs,
      };
      searchHistory.mockResolvedValueOnce(page([moto]));
      service.onModuleInit();
      await service.tick();
      expect(onVehicleEvent).not.toHaveBeenCalled();

      jest.setSystemTime(Date.now() + 61_000);
      searchHistory.mockResolvedValue(page([{ ...moto, lp_text: '77E122305' }]));
      await service.tick();
      expect(onVehicleEvent).toHaveBeenCalledWith(
        expect.objectContaining({ plateNumber: '77E122305' }),
      );
    });

    it('object đã xử lý (không đổi định danh) → quét bù KHÔNG gửi lại', async () => {
      searchHistory.mockResolvedValue(page([face('a')]));
      service.onModuleInit();
      await service.tick();
      jest.setSystemTime(Date.now() + 61_000);
      await service.tick();
      jest.setSystemTime(Date.now() + 61_000);
      await service.tick();
      expect(onFaceEvent).toHaveBeenCalledTimes(1);
    });
  });

  it('[2026-11-27] camera nhận ra mã NV/SV → kiểm tra danh sách giám sát theo user + tên camera', async () => {
    searchHistory.mockResolvedValue({
      total: 1,
      page: 1,
      page_size: 100,
      data: [face('a')],
    });
    service.onModuleInit();
    await service.tick();
    await new Promise((r) => setImmediate(r));
    expect(watchlist.checkPersonWatchlist).toHaveBeenCalledWith(
      'u-emp',
      expect.objectContaining({ channelId: 3, cameraName: 'Phong C401' }),
    );
  });

  it('[2026-11-27] định danh WL-<id> (người ngoài) → kiểm tra theo hồ sơ giám sát', async () => {
    const f = { ...face('w'), face_ident_text: 'WL-pcl9' };
    searchHistory.mockResolvedValue({
      total: 1,
      page: 1,
      page_size: 100,
      data: [f],
    });
    service.onModuleInit();
    await service.tick();
    await new Promise((r) => setImmediate(r));
    expect(watchlist.checkPersonControlEntry).toHaveBeenCalledWith(
      'pcl9',
      expect.objectContaining({ channelId: 3 }),
    );
    expect(watchlist.checkPersonWatchlist).not.toHaveBeenCalled();
  });
});
