/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return */
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { SecurityAlertEntity } from '../../alerts/entities/security-alert.entity.js';
import { CampusDashboardRepository } from '../repositories/campus-dashboard.repository.js';
import { BusinessAdminSummaryService } from './business-admin-summary.service.js';

describe('BusinessAdminSummaryService (CDB-RS-001)', () => {
  let service: BusinessAdminSummaryService;
  let campusRepo: any;
  let alertRepo: any;
  let qbMock: any;

  const build = () => {
    qbMock = {
      select: jest.fn().mockReturnThis(),
      addSelect: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      groupBy: jest.fn().mockReturnThis(),
      getRawMany: jest.fn().mockResolvedValue([]),
    };
    campusRepo = {
      loadZoneHierarchy: jest.fn().mockResolvedValue([]),
      loadDevicesByZone: jest.fn().mockResolvedValue([]),
      loadStalenessMinutes: jest.fn().mockResolvedValue(15),
      loadLatestOccupancy: jest.fn().mockResolvedValue(new Map()),
      loadGateTrafficToday: jest.fn().mockResolvedValue(new Map()),
      countZonesWithDataSince: jest.fn().mockResolvedValue(0),
      loadVehicleControlSince: jest
        .fn()
        .mockResolvedValue({ cars: 0, blocklist: 0, watchlist: 0, listed: 0 }),
    };
    alertRepo = { createQueryBuilder: jest.fn(() => qbMock) };
  };

  const compile = async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        BusinessAdminSummaryService,
        { provide: CampusDashboardRepository, useValue: campusRepo },
        {
          provide: getRepositoryToken(SecurityAlertEntity),
          useValue: alertRepo,
        },
      ],
    }).compile();
    service = module.get(BusinessAdminSummaryService);
  };

  beforeEach(async () => {
    build();
    await compile();
  });

  it('gateTrafficToday: cộng mọi khu, tách riêng lượt xe', async () => {
    campusRepo.loadZoneHierarchy.mockResolvedValue([{ id: 'z1' }, { id: 'z2' }]);
    campusRepo.loadGateTrafficToday.mockResolvedValue(
      new Map([
        [
          'z1',
          { entries: 7, exits: 5, vehicleEntries: 6, vehicleExits: 5 },
        ],
        [
          'z2',
          { entries: 3, exits: 2, vehicleEntries: 3, vehicleExits: 1 },
        ],
      ]),
    );
    const result = await service.getSummary();
    expect(campusRepo.loadGateTrafficToday.mock.calls[0][0]).toEqual([
      'z1',
      'z2',
    ]);
    expect(result.gateTrafficToday).toEqual({
      entriesToday: 10,
      exitsToday: 7,
      vehicleEntriesToday: 9,
      vehicleExitsToday: 6,
    });
  });

  it('securityAlertsBySeverity: đủ 4 key kể cả khi DB không có alert nào', async () => {
    qbMock.getRawMany.mockResolvedValue([]);
    const result = await service.getSummary();
    expect(result.securityAlertsBySeverity).toEqual({
      low: 0,
      medium: 0,
      high: 0,
      critical: 0,
    });
  });

  it('securityAlertsBySeverity: map đúng count theo severity có dữ liệu', async () => {
    qbMock.getRawMany.mockResolvedValue([
      { severity: 'high', count: '3' },
      { severity: 'medium', count: '5' },
    ]);
    const result = await service.getSummary();
    expect(result.securityAlertsBySeverity).toEqual({
      low: 0,
      medium: 5,
      high: 3,
      critical: 0,
    });
  });

  it('zoneOccupancy: khu có dữ liệu = có số liệu từ đầu ngày, tổng số khu gồm cả khu chưa có dữ liệu', async () => {
    campusRepo.loadZoneHierarchy.mockResolvedValue([
      { id: 'z1' },
      { id: 'z2' },
      { id: 'z3' },
    ]);
    campusRepo.countZonesWithDataSince.mockResolvedValue(2);
    campusRepo.loadLatestOccupancy.mockResolvedValue(
      new Map([['z1', { occupancyCount: 5, eventTime: new Date() }]]),
    );
    const result = await service.getSummary();
    expect(result.zoneOccupancy).toEqual({
      totalCount: 5,
      zonesWithDataCount: 2,
      totalZoneCount: 3,
    });
  });

  it('vehicleControl: số xe thấy hôm nay, tách chặn / theo dõi', async () => {
    const today = { cars: 3, blocklist: 1, watchlist: 2, listed: 12 };
    campusRepo.loadVehicleControlSince.mockResolvedValue(today);
    const result = await service.getSummary();
    expect(result.vehicleControlHitsToday).toBe(3);
    expect(result.vehicleControlToday).toEqual(today);
  });

  it('"hôm nay" tính từ 0 giờ Việt Nam', async () => {
    jest.useFakeTimers({ now: new Date('2026-12-23T18:30:00Z') }); // 01:30 ngày 24 giờ VN
    try {
      await service.getSummary();
    } finally {
      jest.useRealTimers();
    }
    expect(campusRepo.countZonesWithDataSince).toHaveBeenCalledWith(
      new Date('2026-12-23T17:00:00Z'),
    );
  });
});
