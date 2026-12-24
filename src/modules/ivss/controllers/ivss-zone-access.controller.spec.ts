/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument */
import { IvssZoneAccessController } from './ivss-zone-access.controller.js';

const ZONE_ID = '097cf988-8976-42d9-a83d-e5a0013022d9';

describe('IvssZoneAccessController (Zone Access Log — đường B, FIX 2026-08-11)', () => {
  let controller: IvssZoneAccessController;
  let svc: any;

  const payload = {
    zoneId: ZONE_ID,
    zoneName: 'Hành lang tầng 2',
    date: '2026-07-28',
    totalEvents: 0,
    matchedCount: 0,
    unmatchedCount: 0,
    pagination: { page: 1, limit: 20, total: 0, totalPages: 0 },
    events: [],
  };

  beforeEach(() => {
    svc = { getZoneAccessLog: jest.fn().mockResolvedValue(payload) };
    controller = new IvssZoneAccessController(svc);
  });

  it('accessLog: truyền zoneId từ param + đủ date/page/limit/search', async () => {
    const r = await controller.accessLog(ZONE_ID, {
      date: '2026-07-28',
      page: 2,
      limit: 50,
      search: 'Long',
    });
    expect(svc.getZoneAccessLog).toHaveBeenCalledWith(ZONE_ID, {
      date: '2026-07-28',
      page: 2,
      limit: 50,
      search: 'Long',
    });
    expect(r.success).toBe(true);
    expect(r.data).toBe(payload);
  });

  it('không truyền query optional → forward undefined cho service (mặc định do DTO lo)', async () => {
    await controller.accessLog(ZONE_ID, {});
    expect(svc.getZoneAccessLog).toHaveBeenCalledWith(ZONE_ID, {
      date: undefined,
      page: undefined,
      limit: undefined,
      search: undefined,
    });
  });

  it('lỗi từ service (vd 404 zone không tồn tại) trồi lên nguyên vẹn', async () => {
    const err = new Error('ZONE_NOT_FOUND');
    svc.getZoneAccessLog.mockRejectedValue(err);
    await expect(controller.accessLog(ZONE_ID, {})).rejects.toThrow(err);
  });

  it('allZonesAccessLog: gọi service với zoneId = null + đủ tham số lọc', async () => {
    const r = await controller.allZonesAccessLog({
      from: '2026-12-07',
      to: '2026-12-10',
      page: 1,
      limit: 9,
      status: 'matched',
    });
    expect(svc.getZoneAccessLog).toHaveBeenCalledWith(null, {
      date: undefined,
      from: '2026-12-07',
      to: '2026-12-10',
      page: 1,
      limit: 9,
      search: undefined,
      status: 'matched',
      fromTime: undefined,
      toTime: undefined,
      cameras: undefined,
    });
    expect(r.success).toBe(true);
    expect(r.data).toBe(payload);
  });

  it('allZonesAccessLog: truyền fromTime/toTime/cameras (Tìm gần đây)', async () => {
    await controller.allZonesAccessLog({
      fromTime: '2026-12-09T03:34:26.000Z',
      toTime: '2026-12-09T03:34:36.000Z',
      cameras: ['T1-3'],
    });
    expect(svc.getZoneAccessLog).toHaveBeenCalledWith(
      null,
      expect.objectContaining({
        fromTime: '2026-12-09T03:34:26.000Z',
        toTime: '2026-12-09T03:34:36.000Z',
        cameras: ['T1-3'],
      }),
    );
  });

  it('accessLog (1 khu vực) cũng truyền fromTime/toTime/cameras', async () => {
    await controller.accessLog(ZONE_ID, { cameras: ['G-2'] });
    expect(svc.getZoneAccessLog).toHaveBeenCalledWith(
      ZONE_ID,
      expect.objectContaining({ cameras: ['G-2'] }),
    );
  });

  it('cameras: data là danh sách tên, khu vực của từng camera nằm ở meta', async () => {
    svc.listCameras = jest.fn().mockResolvedValue([
      { name: 'G-1', zoneIds: ['z1'] },
      { name: 'T1-3', zoneIds: [] },
    ]);
    const r = await controller.cameras();
    expect(r).toEqual({
      success: true,
      message: 'Camera list retrieved',
      data: ['G-1', 'T1-3'],
      meta: { zoneIds: { 'G-1': ['z1'], 'T1-3': [] } },
    });
  });
});
