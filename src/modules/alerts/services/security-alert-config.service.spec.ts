/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return */
import { Test, TestingModule } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { ConfigService } from '@nestjs/config';
import { BadRequestException } from '@nestjs/common';
import { SecurityAlertConfigService } from './security-alert-config.service.js';
import { AuditLogsService } from '../../administration/services/audit-logs.service.js';

describe('SecurityAlertConfigService (ASC-001 auto-resolve timeout)', () => {
  let service: SecurityAlertConfigService;
  let repoMock: any;
  let dsMock: any;
  let cfg: Record<string, unknown>;
  let auditMock: any;

  const build = async () => {
    repoMock = {
      findOne: jest.fn().mockResolvedValue(null),
      save: jest.fn((x: any) => Promise.resolve(x)),
      create: jest.fn((x: any) => x),
    };
    dsMock = { getRepository: jest.fn(() => repoMock) };
    auditMock = { logAction: jest.fn().mockResolvedValue(undefined) };
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SecurityAlertConfigService,
        { provide: DataSource, useValue: dsMock },
        {
          provide: ConfigService,
          useValue: { get: (k: string, d?: unknown) => cfg[k] ?? d },
        },
        { provide: AuditLogsService, useValue: auditMock },
      ],
    }).compile();
    service = module.get(SecurityAlertConfigService);
  };

  beforeEach(async () => {
    cfg = {};
    await build();
  });

  it('source=system_configs khi có row hợp lệ', async () => {
    repoMock.findOne.mockResolvedValue({ configValue: '20' });
    const r = await service.getEffectiveTimeoutMinutes();
    expect(r).toEqual({ value: 20, source: 'system_configs' });
  });

  it('source=env khi không có row nhưng env hợp lệ', async () => {
    repoMock.findOne.mockResolvedValue(null);
    cfg = { SECURITY_ALERTS_AUTO_RESOLVE_TIMEOUT_MINUTES: 30 };
    const r = await service.getEffectiveTimeoutMinutes();
    expect(r).toEqual({ value: 30, source: 'env' });
  });

  it('source=default (15 phút) khi không row + không env', async () => {
    repoMock.findOne.mockResolvedValue(null);
    const r = await service.getEffectiveTimeoutMinutes();
    expect(r).toEqual({ value: 15, source: 'default' });
  });

  it('row value < min (1) → bỏ qua, fallback default', async () => {
    repoMock.findOne.mockResolvedValue({ configValue: '0' });
    const r = await service.getEffectiveTimeoutMinutes();
    expect(r).toEqual({ value: 15, source: 'default' });
  });

  it('getTimeoutMinutes trả gọn số phút hiệu lực', async () => {
    repoMock.findOne.mockResolvedValue({ configValue: '25' });
    const n = await service.getTimeoutMinutes();
    expect(n).toBe(25);
  });

  it('update: key chưa có → create version_no=1 + group security_alerts + value_type number', async () => {
    repoMock.findOne.mockResolvedValue(null);
    await service.update({ autoResolveTimeoutMinutes: 20 }, 'admin1');
    expect(repoMock.create).toHaveBeenCalledWith(
      expect.objectContaining({
        configKey: 'security_alerts.auto_resolve_timeout_minutes',
        configValue: '20',
        valueType: 'number',
        configGroup: 'security_alerts',
        versionNo: 1,
        isSensitive: false,
        updatedBy: 'admin1',
      }),
    );
    expect(auditMock.logAction).toHaveBeenCalledTimes(1);
  });

  it('update: key đã có → version_no++ + updatedBy', async () => {
    repoMock.findOne.mockResolvedValue({
      configKey: 'security_alerts.auto_resolve_timeout_minutes',
      configValue: '15',
      versionNo: 2,
    });
    await service.update({ autoResolveTimeoutMinutes: 30 }, 'admin1');
    const saved = repoMock.save.mock.calls[0][0];
    expect(saved.configValue).toBe('30');
    expect(saved.versionNo).toBe(3);
    expect(saved.updatedBy).toBe('admin1');
  });

  it('update: value < min → BadRequestException', async () => {
    await expect(
      service.update({ autoResolveTimeoutMinutes: 0 }, 'admin1'),
    ).rejects.toThrow(BadRequestException);
  });

  it('update: không truyền field → BadRequestException (NO_CONFIG_FIELDS)', async () => {
    await expect(service.update({}, 'admin1')).rejects.toThrow(
      BadRequestException,
    );
  });

  it('getAll trả đúng các key + source', async () => {
    repoMock.findOne.mockResolvedValue(null);
    const all = await service.getAll();
    expect(Object.keys(all)).toEqual([
      'autoResolveTimeoutMinutes',
      'occurrenceDebounceSeconds',
      'autoResolveEnabled',
      'autoResolveHours',
    ]);
    expect(all.autoResolveTimeoutMinutes).toEqual({
      value: 15,
      source: 'default',
    });
    expect(all.occurrenceDebounceSeconds).toEqual({
      value: 5,
      source: 'default',
    });
  });

  describe('occurrenceDebounceSeconds (fix 2026-08-11, chống thổi phồng occurrence_count)', () => {
    it('source=system_configs khi có row hợp lệ', async () => {
      repoMock.findOne.mockResolvedValue({ configValue: '10' });
      const r = await service.getEffectiveDebounceSeconds();
      expect(r).toEqual({ value: 10, source: 'system_configs' });
    });

    it('source=env khi không có row nhưng env hợp lệ', async () => {
      repoMock.findOne.mockResolvedValue(null);
      cfg = { SECURITY_ALERT_OCCURRENCE_DEBOUNCE_SECONDS: 8 };
      const r = await service.getEffectiveDebounceSeconds();
      expect(r).toEqual({ value: 8, source: 'env' });
    });

    it('source=default (5s) khi không row + không env', async () => {
      repoMock.findOne.mockResolvedValue(null);
      const r = await service.getEffectiveDebounceSeconds();
      expect(r).toEqual({ value: 5, source: 'default' });
    });

    it('row value = 0 hợp lệ (min=0, KHÁC autoResolveTimeoutMinutes min=1)', async () => {
      repoMock.findOne.mockResolvedValue({ configValue: '0' });
      const r = await service.getEffectiveDebounceSeconds();
      expect(r).toEqual({ value: 0, source: 'system_configs' });
    });

    it('row value âm → bỏ qua, fallback default', async () => {
      repoMock.findOne.mockResolvedValue({ configValue: '-1' });
      const r = await service.getEffectiveDebounceSeconds();
      expect(r).toEqual({ value: 5, source: 'default' });
    });

    it('getDebounceSeconds trả gọn số giây hiệu lực', async () => {
      repoMock.findOne.mockResolvedValue({ configValue: '12' });
      const n = await service.getDebounceSeconds();
      expect(n).toBe(12);
    });

    it('đợt 1: getDebounceSeconds cache — lần 2 không đọc DB; update() xóa cache', async () => {
      repoMock.findOne.mockResolvedValue({ configValue: '12' });
      await service.getDebounceSeconds();
      await service.getDebounceSeconds();
      expect(repoMock.findOne).toHaveBeenCalledTimes(1);
      await service.update({ occurrenceDebounceSeconds: 9 }, 'admin1');
      repoMock.findOne.mockResolvedValue({ configValue: '9' });
      expect(await service.getDebounceSeconds()).toBe(9);
    });

    it('update: chỉ occurrenceDebounceSeconds → upsert đúng key, KHÔNG đụng autoResolveTimeoutMinutes', async () => {
      repoMock.findOne.mockResolvedValue(null);
      await service.update({ occurrenceDebounceSeconds: 7 }, 'admin1');
      expect(repoMock.create).toHaveBeenCalledTimes(1);
      expect(repoMock.create).toHaveBeenCalledWith(
        expect.objectContaining({
          configKey: 'security_alerts.occurrence_debounce_seconds',
          configValue: '7',
          configGroup: 'security_alerts',
        }),
      );
    });

    it('update: cả 2 field cùng lúc → upsert cả 2 key', async () => {
      repoMock.findOne.mockResolvedValue(null);
      await service.update(
        { autoResolveTimeoutMinutes: 20, occurrenceDebounceSeconds: 7 },
        'admin1',
      );
      expect(repoMock.create).toHaveBeenCalledTimes(2);
    });

    it('update: occurrenceDebounceSeconds < min(0) → BadRequestException', async () => {
      await expect(
        service.update({ occurrenceDebounceSeconds: -1 }, 'admin1'),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('tự đóng theo từng loại', () => {
    const rows = (m: Record<string, string>) =>
      repoMock.findOne.mockImplementation(({ where }: any) =>
        Promise.resolve(
          m[where.configKey] === undefined
            ? null
            : { configKey: where.configKey, configValue: m[where.configKey] },
        ),
      );
    const ENABLED = 'security_alerts.auto_resolve_enabled';
    const HOURS = 'security_alerts.auto_resolve_hours';

    it('chưa cấu hình → tắt; danh sách theo dõi không tự đóng, biển số lạ 7 ngày', async () => {
      const r = await service.getAll();
      expect(r.autoResolveEnabled).toEqual({ value: false, source: 'default' });
      expect(r.autoResolveHours).toMatchObject({
        unknown_vehicle: 168,
        stranger: 24,
        person_watchlist_match: 0,
        vehicle_control_match: 0,
      });
    });

    it('chưa lưu trên màn hình → theo cờ .env; đã lưu thì màn hình thắng', async () => {
      cfg = { SCHEDULER_SECURITY_ALERT_AUTO_RESOLVE_ENABLED: true };
      expect(await service.getEffectiveAutoResolveEnabled()).toEqual({
        value: true,
        source: 'env',
      });
      rows({ [ENABLED]: 'false' });
      expect(await service.getEffectiveAutoResolveEnabled()).toEqual({
        value: false,
        source: 'system_configs',
      });
    });

    it('giá trị lưu bị hỏng hoặc ngoài khoảng → dùng mặc định của loại đó', async () => {
      rows({ [HOURS]: '{"stranger":-5,"crowd":48,"la_hoac":3}' });
      const h = await service.getAutoResolveHours();
      expect(h.stranger).toBe(24);
      expect(h.crowd).toBe(48);
      expect(h).not.toHaveProperty('la_hoac');
      rows({ [HOURS]: 'khong phai json' });
      expect((await service.getAutoResolveHours()).crowd).toBe(24);
    });

    it('lưu một loại → các loại khác giữ nguyên, có ghi nhật ký', async () => {
      rows({ [HOURS]: '{"crowd":48}' });
      await service.update(
        { autoResolveEnabled: true, autoResolveHours: { stranger: 12 } },
        'admin1',
      );
      const saved = Object.fromEntries(
        repoMock.save.mock.calls.map(([x]: any) => [x.configKey, x]),
      );
      expect(saved[ENABLED]).toMatchObject({
        configValue: 'true',
        valueType: 'boolean',
      });
      expect(saved[HOURS].valueType).toBe('json');
      expect(JSON.parse(saved[HOURS].configValue)).toMatchObject({
        stranger: 12,
        crowd: 48,
      });
      expect(auditMock.logAction).toHaveBeenCalledTimes(1);
    });

    it.each([
      [{ stranger: -1 }],
      [{ stranger: 1.5 }],
      [{ stranger: 8761 }],
      [{ device_error: 5 }],
      [{ la_hoac: 5 }],
    ])('từ chối %j và không lưu gì', async (autoResolveHours) => {
      await expect(
        service.update(
          { autoResolveEnabled: true, autoResolveHours } as any,
          'a',
        ),
      ).rejects.toThrow(BadRequestException);
      expect(repoMock.save).not.toHaveBeenCalled();
    });
  });
});
