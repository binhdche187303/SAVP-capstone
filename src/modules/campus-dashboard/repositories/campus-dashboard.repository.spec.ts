/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return */
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { ZoneEntity } from '../../zones/entities/zone.entity.js';
import { IoTDeviceEntity } from '../../iot/entities/iot-device.entity.js';
import { CampusDashboardRepository } from './campus-dashboard.repository.js';

describe('CampusDashboardRepository (CDB-001 / UC-126)', () => {
  let repo: CampusDashboardRepository;
  let zoneRepo: any;
  let deviceRepo: any;
  let configRepo: any;
  let dataSourceMock: any;

  const build = () => {
    zoneRepo = { find: jest.fn().mockResolvedValue([]) };
    deviceRepo = { find: jest.fn().mockResolvedValue([]) };
    configRepo = { findOne: jest.fn().mockResolvedValue(null) };
    dataSourceMock = {
      getRepository: jest.fn(() => configRepo),
      query: jest.fn().mockResolvedValue([]),
    };
  };

  const compile = async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CampusDashboardRepository,
        { provide: getRepositoryToken(ZoneEntity), useValue: zoneRepo },
        { provide: getRepositoryToken(IoTDeviceEntity), useValue: deviceRepo },
        { provide: DataSource, useValue: dataSourceMock },
      ],
    }).compile();
    repo = module.get(CampusDashboardRepository);
  };

  beforeEach(async () => {
    build();
    await compile();
  });

  it('loadZoneHierarchy: filter building/floor được truyền đúng vào where', async () => {
    await repo.loadZoneHierarchy({ building: 'Tòa A', floor: '2' });
    expect(zoneRepo.find).toHaveBeenCalledWith({
      where: { deletedAt: expect.anything(), building: 'Tòa A', floor: '2' },
      order: { building: 'ASC', floor: 'ASC', zoneName: 'ASC' },
    });
  });

  it('loadZoneHierarchy: không filter → where chỉ có deletedAt', async () => {
    await repo.loadZoneHierarchy({});
    const callArg = zoneRepo.find.mock.calls[0][0];
    expect(callArg.where.building).toBeUndefined();
    expect(callArg.where.floor).toBeUndefined();
  });

  it('loadDevicesByZone: zoneIds rỗng → trả [] KHÔNG gọi repo', async () => {
    const result = await repo.loadDevicesByZone([]);
    expect(result).toEqual([]);
    expect(deviceRepo.find).not.toHaveBeenCalled();
  });

  it('loadDevicesByZone: zoneIds có giá trị → gọi repo.find với In(...)', async () => {
    deviceRepo.find.mockResolvedValue([{ id: 'd1' }]);
    const result = await repo.loadDevicesByZone(['z1', 'z2']);
    expect(result).toEqual([{ id: 'd1' }]);
    expect(deviceRepo.find).toHaveBeenCalled();
  });

  it('loadStalenessMinutes: chưa có dòng cấu hình → fallback mặc định 15', async () => {
    configRepo.findOne.mockResolvedValue(null);
    const result = await repo.loadStalenessMinutes();
    expect(result).toBe(15);
  });

  it('loadStalenessMinutes: có dòng cấu hình hợp lệ → dùng giá trị đó', async () => {
    configRepo.findOne.mockResolvedValue({ configValue: '30' });
    const result = await repo.loadStalenessMinutes();
    expect(result).toBe(30);
  });

  it('loadStalenessMinutes: giá trị không hợp lệ (NaN/âm) → fallback mặc định 15', async () => {
    configRepo.findOne.mockResolvedValue({ configValue: 'not-a-number' });
    expect(await repo.loadStalenessMinutes()).toBe(15);

    configRepo.findOne.mockResolvedValue({ configValue: '-5' });
    expect(await repo.loadStalenessMinutes()).toBe(15);
  });

  const since = new Date('2026-12-24T00:00:00Z');

  it('không có khu nào → không truy vấn', async () => {
    expect((await repo.loadLatestOccupancy([], since)).size).toBe(0);
    expect((await repo.loadLineFlowToday([], since)).size).toBe(0);
    expect((await repo.loadGateTrafficToday([], since)).size).toBe(0);
    expect(dataSourceMock.query).not.toHaveBeenCalled();
  });

  it('loadLatestOccupancy: chỉ lấy số người thật, bỏ số lượt qua vạch của HGVision', async () => {
    const at = new Date('2026-12-24T03:00:00Z');
    dataSourceMock.query.mockResolvedValue([
      { zone_id: 'z1', occupancy_count: 7, event_time: at },
    ]);
    const result = await repo.loadLatestOccupancy(['z1', 'z2'], since);
    expect(result.get('z1')).toEqual({ occupancyCount: 7, eventTime: at });
    expect(result.has('z2')).toBe(false);
    const [sql, params] = dataSourceMock.query.mock.calls[0];
    expect(sql).toContain("IS DISTINCT FROM 'hgvision_counting'");
    expect(params).toEqual([['z1', 'z2'], since]);
  });

  it('loadLineFlowToday: cộng lượt vào / ra qua vạch theo khu (Postgres trả chuỗi → số)', async () => {
    const at = new Date('2026-12-24T03:00:00Z');
    dataSourceMock.query.mockResolvedValue([
      { zone_id: 'z1', in_today: '645', out_today: '107', last_at: at },
    ]);
    const result = await repo.loadLineFlowToday(['z1'], since);
    expect(result.get('z1')).toEqual({
      inToday: 645,
      outToday: 107,
      lastAt: at,
    });
  });

  it('loadGateTrafficToday: tách riêng lượt xe', async () => {
    const at = new Date('2026-12-24T03:00:00Z');
    dataSourceMock.query.mockResolvedValue([
      {
        zone_id: 'z1',
        entries: '167',
        exits: '95',
        vehicle_entries: '166',
        vehicle_exits: '95',
        last_at: at,
      },
    ]);
    const result = await repo.loadGateTrafficToday(['z1'], since);
    expect(result.get('z1')).toEqual({
      entries: 167,
      exits: 95,
      vehicleEntries: 166,
      vehicleExits: 95,
      lastAt: at,
    });
  });

  it('countZonesWithDataSince: trả số khu có dữ liệu', async () => {
    dataSourceMock.query.mockResolvedValue([{ total: '11' }]);
    expect(await repo.countZonesWithDataSince(since)).toBe(11);
  });

  it('loadVehicleControlSince: số xe theo loại danh sách, số biển đang kiểm soát', async () => {
    dataSourceMock.query.mockResolvedValue([
      { cars: '3', blocklist: '1', watchlist: '2', listed: '12' },
    ]);
    expect(await repo.loadVehicleControlSince(since)).toEqual({
      cars: 3,
      blocklist: 1,
      watchlist: 2,
      listed: 12,
    });
  });
});
