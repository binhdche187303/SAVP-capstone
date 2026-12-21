/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument */
import { VehicleControlAlertService } from './vehicle-control-alert.service.js';

describe('VehicleControlAlertService (VCC-001 / UC9)', () => {
  let service: VehicleControlAlertService;
  let controlListMock: any;
  let notifMock: any;
  let dsMock: any;
  let alertRulesMock: any;
  let alertsMock: any;
  let cfg: Record<string, unknown>;

  const adminRows = [{ id: 'admin1' }, { id: 'admin2' }];
  const blocklistMatch = {
    id: 'cl1',
    plateNumber: '30A12345',
    listType: 'blocklist',
    reason: 'stolen',
  };
  const watchlistMatch = {
    id: 'cl2',
    plateNumber: '30A12345',
    listType: 'watchlist',
    reason: null,
  };

  const build = () => {
    controlListMock = { checkControlList: jest.fn().mockResolvedValue(null) };
    notifMock = { createNotification: jest.fn().mockResolvedValue({}) };
    dsMock = {
      manager: { query: jest.fn().mockResolvedValue(adminRows) },
    };
    alertRulesMock = {
      findEffectiveRule: jest
        .fn()
        .mockResolvedValue({ rule: null, suppressed: false }),
    };
    alertsMock = { recordAlert: jest.fn().mockResolvedValue({ isNew: true }) };
    const cfgMock = { get: (k: string, d?: unknown) => cfg[k] ?? d };
    service = new VehicleControlAlertService(
      controlListMock,
      notifMock,
      cfgMock as any,
      dsMock,
      alertRulesMock,
      alertsMock,
    );
  };

  beforeEach(() => {
    cfg = {};
    build();
  });

  const ctx = { channelId: 5, direction: 'enter' };

  it('không match → KHÔNG gọi createNotification', async () => {
    await service.evaluate('30A12345', ctx);
    expect(notifMock.createNotification).not.toHaveBeenCalled();
  });

  it('blocklist match → createNotification 1 lần, priority HIGH, đúng notificationType + recipient', async () => {
    controlListMock.checkControlList.mockResolvedValue(blocklistMatch);
    await service.evaluate('30A12345', ctx);
    expect(notifMock.createNotification).toHaveBeenCalledTimes(1);
    const dto = notifMock.createNotification.mock.calls[0][0];
    expect(dto.notificationType).toBe('vehicle_control_list_match');
    expect(dto.priority).toBe('high');
    expect(dto.channel).toBe('in_app');
    expect(dto.recipientUserIds).toEqual(['admin1', 'admin2']);
    // Tiếng Việt thật, không phải chuỗi escape literal "ả" (lộ ra ở WS realtime)
    expect(dto.subject).toBe('Cảnh báo: xe trong danh sách chặn');
    expect(dto.content).toContain('Biển số 30A12345 được ghi nhận tại cổng (đi vào).');
    expect(dto.content).not.toMatch(/channel|direction/);
    expect(dto.content).toContain('Lý do: stolen.');
    expect(`${dto.subject}${dto.content}`).not.toMatch(/\\u[0-9a-fA-F]{4}/);
    expect(dto.payloadJson).toMatchObject({
      plateNumber: '30A12345',
      listType: 'blocklist',
      reason: 'stolen',
      channelId: 5,
      direction: 'enter',
      controlListEntryId: 'cl1',
    });
  });

  it('watchlist match → priority NORMAL, subject/content khác blocklist', async () => {
    controlListMock.checkControlList.mockResolvedValue(watchlistMatch);
    await service.evaluate('30A12345', ctx);
    const dto = notifMock.createNotification.mock.calls[0][0];
    expect(dto.priority).toBe('normal');
    expect(dto.subject).not.toBe('Cảnh báo: xe trong danh sách chặn');
    expect(dto.payloadJson.listType).toBe('watchlist');
  });

  it('nội dung dùng tên khu vực của kênh camera, hướng đi tiếng Việt, không lộ channel/direction', async () => {
    controlListMock.checkControlList.mockResolvedValue(blocklistMatch);
    dsMock.manager.query.mockImplementation((sql: string) => {
      if (sql.includes('FROM system_configs'))
        return Promise.resolve([
          { config_json: { '7': '11111111-1111-1111-1111-111111111111' } },
        ]);
      if (sql.includes('FROM zones'))
        return Promise.resolve([{ zone_name: 'Cổng chính' }]);
      if (sql.includes('FROM vehicle_registrations')) return Promise.resolve([]);
      return Promise.resolve(adminRows);
    });
    await service.evaluate('10DS10086', { channelId: 7, direction: 'seen' });
    const dto = notifMock.createNotification.mock.calls[0][0];
    expect(dto.content).toBe(
      'Biển số 10DS10086 được ghi nhận tại Cổng chính. Danh sách: chặn. Lý do: stolen.',
    );
    expect(dto.payloadJson).toMatchObject({ zoneName: 'Cổng chính', channelId: 7 });
  });

  it('xe lạ thông thường → mức thấp (chỉ gom nhóm, không đếm trên chuông)', async () => {
    dsMock.manager.query.mockImplementation((sql: string) => {
      if (sql.includes('FROM vehicle_registrations')) return Promise.resolve([]);
      return Promise.resolve(adminRows);
    });
    await service.evaluate('51H35379', ctx);
    const dto = notifMock.createNotification.mock.calls[0][0];
    expect(dto.notificationType).toBe('unknown_vehicle_alert');
    expect(dto.priority).toBe('low');
  });

  it('xe lạ → chỉ Bảo vệ + Quản trị hệ thống; xe danh sách chặn → thêm Quản trị nghiệp vụ', async () => {
    const roleArgs: string[][] = [];
    dsMock.manager.query.mockImplementation((sql: string, params?: unknown[]) => {
      if (sql.includes('FROM vehicle_registrations')) return Promise.resolve([]);
      if (sql.includes('FROM users')) roleArgs.push(params![0] as string[]);
      return Promise.resolve(adminRows);
    });
    await service.evaluate('51H35379', ctx);
    controlListMock.checkControlList.mockResolvedValue(blocklistMatch);
    await service.evaluate('29A99999', ctx);
    expect(roleArgs).toEqual([
      ['GUARD', 'SYSTEM_ADMIN'],
      ['GUARD', 'BUSINESS_ADMIN', 'SYSTEM_ADMIN'],
    ]);
  });

  describe('throttle theo plate', () => {
    it('2 lần liên tiếp cùng plate trong window → chỉ 1 createNotification', async () => {
      controlListMock.checkControlList.mockResolvedValue(blocklistMatch);
      await service.evaluate('30A12345', ctx);
      await service.evaluate('30A12345', ctx);
      expect(notifMock.createNotification).toHaveBeenCalledTimes(1);
    });

    it('plate khác → KHÔNG bị throttle chéo', async () => {
      controlListMock.checkControlList.mockResolvedValue(blocklistMatch);
      await service.evaluate('30A12345', ctx);
      controlListMock.checkControlList.mockResolvedValue({
        ...blocklistMatch,
        id: 'cl3',
        plateNumber: '51F99999',
      });
      await service.evaluate('51F99999', ctx);
      expect(notifMock.createNotification).toHaveBeenCalledTimes(2);
    });

    it('qua khỏi throttle window → gọi lại createNotification', async () => {
      cfg = { VEHICLE_CONTROL_ALERT_THROTTLE_SECONDS: 1 }; // 1s cho test nhanh
      build();
      controlListMock.checkControlList.mockResolvedValue(blocklistMatch);
      const nowSpy = jest.spyOn(Date, 'now');
      nowSpy.mockReturnValue(1_000_000);
      await service.evaluate('30A12345', ctx);
      nowSpy.mockReturnValue(1_000_000 + 1500); // >1s sau
      await service.evaluate('30A12345', ctx);
      expect(notifMock.createNotification).toHaveBeenCalledTimes(2);
      nowSpy.mockRestore();
    });
  });

  it('recipient rỗng → KHÔNG gọi createNotification, KHÔNG throw', async () => {
    controlListMock.checkControlList.mockResolvedValue(blocklistMatch);
    dsMock.manager.query.mockResolvedValue([]);
    await expect(service.evaluate('30A12345', ctx)).resolves.toBeUndefined();
    expect(notifMock.createNotification).not.toHaveBeenCalled();
  });

  describe('NotThrow', () => {
    it('checkControlList reject → evaluate KHÔNG throw', async () => {
      controlListMock.checkControlList.mockRejectedValue(new Error('db boom'));
      await expect(service.evaluate('30A12345', ctx)).resolves.toBeUndefined();
    });

    it('createNotification reject → evaluate KHÔNG throw', async () => {
      controlListMock.checkControlList.mockResolvedValue(blocklistMatch);
      notifMock.createNotification.mockRejectedValue(new Error('queue down'));
      await expect(service.evaluate('30A12345', ctx)).resolves.toBeUndefined();
    });

    it('resolveRecipients (dataSource.query) reject → evaluate KHÔNG throw', async () => {
      controlListMock.checkControlList.mockResolvedValue(blocklistMatch);
      dsMock.manager.query.mockRejectedValue(new Error('conn refused'));
      await expect(service.evaluate('30A12345', ctx)).resolves.toBeUndefined();
    });
  });

  describe('ASM-001 (Bước 3 / 3d) — recordAlert wiring', () => {
    it('suppressed=true → KHÔNG gọi recordAlert lẫn createNotification (AF1)', async () => {
      controlListMock.checkControlList.mockResolvedValue(blocklistMatch);
      alertRulesMock.findEffectiveRule.mockResolvedValue({
        rule: null,
        suppressed: true,
      });
      await service.evaluate('30A12345', ctx);
      expect(alertsMock.recordAlert).not.toHaveBeenCalled();
      expect(notifMock.createNotification).not.toHaveBeenCalled();
    });

    it('không suppressed → recordAlert gọi TRƯỚC createNotification, severity đúng theo listType', async () => {
      controlListMock.checkControlList.mockResolvedValue(blocklistMatch);
      const callOrder: string[] = [];
      alertsMock.recordAlert.mockImplementation(() => {
        callOrder.push('recordAlert');
        return Promise.resolve({ isNew: true });
      });
      notifMock.createNotification.mockImplementation(() => {
        callOrder.push('createNotification');
        return Promise.resolve({});
      });
      await service.evaluate('30A12345', ctx);
      expect(callOrder).toEqual(['recordAlert', 'createNotification']);
      const input = alertsMock.recordAlert.mock.calls[0][0];
      expect(input.alertType).toBe('vehicle_control_match');
      expect(input.zoneId).toBeNull();
      expect(input.severity).toBe('high'); // blocklist
      expect(input.payloadJson).toMatchObject({ plateNumber: '30A12345' });
    });

    it('watchlist match → severity medium', async () => {
      controlListMock.checkControlList.mockResolvedValue(watchlistMatch);
      await service.evaluate('30A12345', ctx);
      expect(alertsMock.recordAlert.mock.calls[0][0].severity).toBe('medium');
    });

    it('recordAlert lỗi → NotThrow riêng, createNotification VẪN được gọi', async () => {
      controlListMock.checkControlList.mockResolvedValue(blocklistMatch);
      alertsMock.recordAlert.mockRejectedValue(new Error('db down'));
      await expect(service.evaluate('30A12345', ctx)).resolves.toBeUndefined();
      expect(notifMock.createNotification).toHaveBeenCalledTimes(1);
    });

    it('ruleId truyền từ findEffectiveRule khi có rule', async () => {
      controlListMock.checkControlList.mockResolvedValue(blocklistMatch);
      alertRulesMock.findEffectiveRule.mockResolvedValue({
        rule: { id: 'rule-1' },
        suppressed: false,
      });
      await service.evaluate('30A12345', ctx);
      expect(alertsMock.recordAlert.mock.calls[0][0].ruleId).toBe('rule-1');
    });
  });

  // === UC-108: New scenarios ===

  describe('UC-108 unknown_vehicle and vehicle_unauthorized', () => {
    const noRegRows = []; // empty = no registration exists
    const pendingRows = [{ status: 'pending' }];
    const rejectedRows = [{ status: 'rejected' }];
    const activeRows = [{ status: 'active' }];

    // Reset mock to simulate no controlList match
    function resetMock() {
      controlListMock.checkControlList.mockResolvedValue(null);
      dsMock.manager.query.mockReset();
    }

    it('AC-003: unknown vehicle (no registration) -> unknown_vehicle alert', async () => {
      resetMock();
      dsMock.manager.query.mockImplementation((sql: string) => {
        if (sql.includes('FROM vehicle_registrations'))
          return Promise.resolve(noRegRows);
        return Promise.resolve(adminRows);
      });
      await service.evaluate('UNKNOWN01', ctx);
      const input = alertsMock.recordAlert.mock.calls[0]?.[0];
      expect(input.alertType).toBe('unknown_vehicle');
      expect(input.severity).toBe('medium');
    });

    it('AC-004: pending registration -> vehicle_unauthorized alert', async () => {
      resetMock();
      dsMock.manager.query.mockImplementation((sql: string) => {
        if (sql.includes('FROM vehicle_registrations'))
          return Promise.resolve(pendingRows);
        return Promise.resolve(adminRows);
      });
      await service.evaluate('PENDING01', ctx);
      const input = alertsMock.recordAlert.mock.calls[0]?.[0];
      expect(input.alertType).toBe('vehicle_unauthorized');
      expect(input.severity).toBe('low');
    });

    it('rejected registration -> vehicle_unauthorized alert', async () => {
      resetMock();
      dsMock.manager.query.mockImplementation((sql: string) => {
        if (sql.includes('FROM vehicle_registrations'))
          return Promise.resolve(rejectedRows);
        return Promise.resolve(adminRows);
      });
      await service.evaluate('REJECTED01', ctx);
      const input = alertsMock.recordAlert.mock.calls[0]?.[0];
      expect(input.alertType).toBe('vehicle_unauthorized');
      expect(input.severity).toBe('low');
    });

    it('active registration (no controlList) -> no alert', async () => {
      resetMock();
      dsMock.manager.query.mockImplementation((sql: string) => {
        if (sql.includes('FROM vehicle_registrations'))
          return Promise.resolve(activeRows);
        return Promise.resolve(adminRows);
      });
      await service.evaluate('ACTIVE01', ctx);
      expect(alertsMock.recordAlert).not.toHaveBeenCalled();
      expect(notifMock.createNotification).not.toHaveBeenCalled();
    });
  });

  describe('Priority chain (B>C>A>D)', () => {
    it('blocklist + active registration -> blocklist wins', async () => {
      controlListMock.checkControlList.mockResolvedValue(blocklistMatch);
      dsMock.manager.query.mockImplementation((sql: string) => {
        if (sql.includes('FROM vehicle_registrations'))
          return Promise.resolve([{ status: 'active' }]);
        return Promise.resolve(adminRows);
      });
      await service.evaluate('PRIORITY01', ctx);
      const input = alertsMock.recordAlert.mock.calls[0]?.[0];
      expect(input).toBeDefined();
      expect(input.alertType).toBe('vehicle_control_match');
      expect(input.severity).toBe('high');
    });

    it('watchlist + pending registration -> watchlist wins', async () => {
      controlListMock.checkControlList.mockResolvedValue(watchlistMatch);
      dsMock.manager.query.mockImplementation((sql: string) => {
        if (sql.includes('FROM vehicle_registrations'))
          return Promise.resolve([{ status: 'pending' }]);
        return Promise.resolve(adminRows);
      });
      await service.evaluate('PRIORITY02', ctx);
      const input = alertsMock.recordAlert.mock.calls[0]?.[0];
      expect(input.alertType).toBe('vehicle_control_match');
      expect(input.severity).toBe('medium');
    });
  });

  describe('Zone_id resolution (F6, recon R1: qua channel_presence_zone_map, KHÔNG phải iot_devices.channel_id)', () => {
    const ZONE_UUID = '11111111-1111-1111-1111-111111111111';

    it('channel có map trong channel_presence_zone_map -> zoneId included in recordAlert', async () => {
      controlListMock.checkControlList.mockResolvedValue(blocklistMatch);
      dsMock.manager.query.mockImplementation(async (sql: string) => {
        if (sql.includes('FROM system_configs'))
          return Promise.resolve([{ config_json: { '3': ZONE_UUID } }]);
        if (sql.includes('FROM vehicle_registrations'))
          return Promise.resolve([]);
        return Promise.resolve(adminRows);
      });
      await service.evaluate('ZONE01', { channelId: 3, direction: 'enter' });
      const input = alertsMock.recordAlert.mock.calls[0]?.[0];
      expect(input.zoneId).toBe(ZONE_UUID);
    });

    it('channel KHÔNG map -> zoneId=null, KHÔNG chặn alert (bất biến F6)', async () => {
      controlListMock.checkControlList.mockResolvedValue(blocklistMatch);
      dsMock.manager.query.mockImplementation(async (sql: string) => {
        if (sql.includes('FROM system_configs'))
          return Promise.resolve([{ config_json: {} }]);
        if (sql.includes('FROM vehicle_registrations'))
          return Promise.resolve([]);
        return Promise.resolve(adminRows);
      });
      await service.evaluate('ZONE02', ctx);
      const input = alertsMock.recordAlert.mock.calls[0]?.[0];
      expect(input.zoneId).toBeNull();
      expect(alertsMock.recordAlert).toHaveBeenCalledTimes(1);
      expect(notifMock.createNotification).toHaveBeenCalledTimes(1);
    });

    it('đọc system_configs lỗi -> zoneId=null, KHÔNG throw, alert vẫn bắn', async () => {
      controlListMock.checkControlList.mockResolvedValue(blocklistMatch);
      dsMock.manager.query.mockImplementation(async (sql: string) => {
        if (sql.includes('FROM system_configs'))
          return Promise.reject(new Error('conn refused'));
        if (sql.includes('FROM vehicle_registrations'))
          return Promise.resolve([]);
        return Promise.resolve(adminRows);
      });
      await expect(service.evaluate('ZONE03', ctx)).resolves.toBeUndefined();
      const input = alertsMock.recordAlert.mock.calls[0]?.[0];
      expect(input.zoneId).toBeNull();
      expect(notifMock.createNotification).toHaveBeenCalledTimes(1);
    });
  });

  describe('eventId parameter', () => {
    it('eventId passed -> sourceEventId set in recordAlert', async () => {
      controlListMock.checkControlList.mockResolvedValue(blocklistMatch);
      await service.evaluate('EVID01', ctx, 'evt-123');
      const input = alertsMock.recordAlert.mock.calls[0]?.[0];
      expect(input.sourceEventId).toBe('evt-123');
    });

    it('eventId undefined -> sourceEventId null', async () => {
      controlListMock.checkControlList.mockResolvedValue(blocklistMatch);
      await service.evaluate('EVID02', ctx);
      const input = alertsMock.recordAlert.mock.calls[0]?.[0];
      expect(input.sourceEventId).toBeNull();
    });
  });

  // STT 20 (perf 2026-10-08): giảm query trên luồng ingest xe.
  describe('STT 20 perf — giảm query mỗi lượt xe', () => {
    const ZONE_UUID = '22222222-2222-2222-2222-222222222222';
    const sqlCalls = (needle: string): number =>
      (dsMock.manager.query.mock.calls as [string][]).filter(([sql]) =>
        sql.includes(needle),
      ).length;

    beforeEach(() => {
      dsMock.manager.query.mockImplementation((sql: string) => {
        if (sql.includes('FROM system_configs'))
          return Promise.resolve([{ config_json: { '5': ZONE_UUID } }]);
        if (sql.includes('FROM vehicle_registrations'))
          return Promise.resolve([]);
        return Promise.resolve(adminRows);
      });
    });

    afterEach(() => jest.restoreAllMocks());

    it('registeredActive=true → KHÔNG query vehicle_registrations, không cảnh báo', async () => {
      await service.evaluate('30A11111', ctx, 'ev1', {
        registeredActive: true,
      });
      expect(sqlCalls('FROM vehicle_registrations')).toBe(0);
      expect(alertsMock.recordAlert).not.toHaveBeenCalled();
    });

    it('registeredActive=true nhưng trong blocklist → VẪN cảnh báo vehicle_control_match', async () => {
      controlListMock.checkControlList.mockResolvedValue(blocklistMatch);
      await service.evaluate('30A12345', ctx, 'ev1', {
        registeredActive: true,
      });
      expect(alertsMock.recordAlert.mock.calls[0]?.[0].alertType).toBe(
        'vehicle_control_match',
      );
    });

    it('không có cảnh báo → KHÔNG đọc system_configs (zone map)', async () => {
      await service.evaluate('30A11111', ctx, 'ev1', {
        registeredActive: true,
      });
      expect(sqlCalls('FROM system_configs')).toBe(0);
    });

    it('2 cảnh báo trong 30s → zone map + recipients chỉ query 1 lần; quá 30s → query lại', async () => {
      controlListMock.checkControlList.mockResolvedValue(blocklistMatch);
      const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(5_000_000);
      await service.evaluate('30A00001', ctx);
      await service.evaluate('30A00002', ctx);
      // 2 cấu hình (zone map + camera map), mỗi cái 1 lần trong cửa sổ cache.
      expect(sqlCalls('FROM system_configs')).toBe(2);
      expect(sqlCalls('FROM users')).toBe(1);
      expect(alertsMock.recordAlert.mock.calls[1]?.[0].zoneId).toBe(ZONE_UUID);

      nowSpy.mockReturnValue(5_000_000 + 31_000);
      await service.evaluate('30A00003', ctx);
      expect(sqlCalls('FROM system_configs')).toBe(4);
      expect(sqlCalls('FROM users')).toBe(2);
    });

    it('ghi cameraName (hgvision.camera_channel_map theo kênh) vào payload cảnh báo', async () => {
      controlListMock.checkControlList.mockResolvedValue(blocklistMatch);
      dsMock.manager.query.mockImplementation((sql: string) => {
        if (sql.includes('hgvision.camera_channel_map'))
          return Promise.resolve([
            { config_json: { 'Cong chinh': String(ctx.channelId) } },
          ]);
        if (sql.includes('FROM users')) return Promise.resolve(adminRows);
        return Promise.resolve([]);
      });
      await service.evaluate('30A00009', ctx);
      expect(alertsMock.recordAlert.mock.calls[0]?.[0].payloadJson).toMatchObject({
        cameraName: 'Cong chinh',
      });
    });

    it('recipients rỗng KHÔNG bị cache — lần sau có recipient vẫn gửi notification', async () => {
      controlListMock.checkControlList.mockResolvedValue(blocklistMatch);
      let usersCall = 0;
      dsMock.manager.query.mockImplementation((sql: string) => {
        if (sql.includes('FROM users'))
          return Promise.resolve(usersCall++ === 0 ? [] : adminRows);
        return Promise.resolve([]);
      });
      await service.evaluate('30A00001', ctx);
      await service.evaluate('30A00002', ctx);
      expect(notifMock.createNotification).toHaveBeenCalledTimes(1);
    });

    it('đọc zone map lỗi KHÔNG bị cache — lần sau đọc lại được zoneId', async () => {
      controlListMock.checkControlList.mockResolvedValue(blocklistMatch);
      let cfgCall = 0;
      dsMock.manager.query.mockImplementation((sql: string) => {
        if (sql.includes('FROM system_configs')) {
          if (cfgCall++ === 0) return Promise.reject(new Error('timeout'));
          return Promise.resolve([{ config_json: { '5': ZONE_UUID } }]);
        }
        return Promise.resolve(adminRows);
      });
      await service.evaluate('30A00001', ctx);
      await service.evaluate('30A00002', ctx);
      expect(alertsMock.recordAlert.mock.calls[0]?.[0].zoneId).toBeNull();
      expect(alertsMock.recordAlert.mock.calls[1]?.[0].zoneId).toBe(ZONE_UUID);
    });

    it('map throttle vượt trần → dọn các mục đã hết hạn (chống rò bộ nhớ)', async () => {
      const throttle: Map<string, number> = (service as any).lastAlertAt;
      const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(10_000_000);
      for (let i = 0; i < 5000; i++) throttle.set(`OLD${i}`, 0); // đã hết hạn từ lâu
      throttle.set('FRESH', 10_000_000 - 1000); // còn trong cửa sổ 300s
      await service.evaluate('NEW00001', ctx);
      expect(throttle.has('OLD0')).toBe(false);
      expect(throttle.has('FRESH')).toBe(true);
      expect(throttle.has('NEW00001')).toBe(true);
      nowSpy.mockRestore();
    });
  });
  describe('Đợt 3 perf — mỗi biển 1 alert, không thông báo lặp', () => {
    it('recordAlert nhận dedupeKey = biển số (2 xe khác biển cùng zone KHÔNG bị gộp)', async () => {
      controlListMock.checkControlList.mockResolvedValue(blocklistMatch);
      await service.evaluate('30A12345', ctx);
      await service.evaluate('51B67890', ctx);
      expect(alertsMock.recordAlert.mock.calls[0][0].dedupeKey).toBe(
        '30A12345',
      );
      expect(alertsMock.recordAlert.mock.calls[1][0].dedupeKey).toBe(
        '51B67890',
      );
    });

    it('alert của biển vẫn MỞ (isNew=false, chỉ bump) → KHÔNG gửi lại notification', async () => {
      controlListMock.checkControlList.mockResolvedValue(blocklistMatch);
      alertsMock.recordAlert.mockResolvedValue({ isNew: false });
      await service.evaluate('30A12345', ctx);
      expect(alertsMock.recordAlert).toHaveBeenCalledTimes(1);
      expect(notifMock.createNotification).not.toHaveBeenCalled();
    });

    it('alert MỚI (isNew=true) → gửi notification như cũ', async () => {
      controlListMock.checkControlList.mockResolvedValue(blocklistMatch);
      await service.evaluate('30A12345', ctx);
      expect(notifMock.createNotification).toHaveBeenCalledTimes(1);
    });
  });
});
