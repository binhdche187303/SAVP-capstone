import { IotAuditRepository } from './iot-audit.repository.js';
import { auditRequestContext } from '../../../common/utils/audit-request-context';

describe('IotAuditRepository.logConfigureAi (UC-96)', () => {
  it('INSERT audit_logs với action_type=configure_ai + bound param (3 cờ + deviceId)', async () => {
    const repo = new IotAuditRepository();
    const query = jest.fn().mockResolvedValue(undefined);
    const em = { query } as never;

    const configMetadata = {
      face_recognition: true,
      plate_recognition: false,
      people_counting: true,
      configured_at: '2026-07-23T00:00:00.000Z',
    };
    await repo.logConfigureAi(em, {
      userId: 'u1',
      deviceId: 'dev1',
      configMetadata,
    });

    expect(query).toHaveBeenCalledTimes(1);
    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain("'configure_ai'");
    expect(sql).toContain("'iot_devices'");
    expect(sql).toContain('$3::jsonb');
    expect(params[0]).toBe('u1');
    expect(params[1]).toBe('dev1');
    expect(params[2]).toBe(JSON.stringify(configMetadata));
  });

  it('userId null vẫn ghi (system/không xác định)', async () => {
    const repo = new IotAuditRepository();
    const query = jest.fn().mockResolvedValue(undefined);
    await repo.logConfigureAi({ query } as never, {
      userId: null,
      deviceId: 'dev1',
      configMetadata: { face_recognition: true },
    });
    expect((query.mock.calls[0] as unknown[])[0]).toBeDefined();
    expect(query).toHaveBeenCalledTimes(1);
  });
});

describe('IotAuditRepository.logDeviceUpdate', () => {
  it('stores change reason alongside before/after values using bound parameters', async () => {
    const query = jest.fn().mockResolvedValue(undefined);
    const changes = { deviceCode: { old: 'HT-1', new: 'HT-NEW' } };
    await new IotAuditRepository().logDeviceUpdate({ query } as never, {
      userId: 'user-1', deviceId: 'device-1', changes, reason: 'Sửa mã thiết bị',
    });
    expect(query).toHaveBeenCalledTimes(1);
    const [sql, params] = query.mock.calls[0];
    expect(sql).toContain('$3::jsonb');
    expect(params.slice(0, 2)).toEqual(['user-1', 'device-1']);
    expect(JSON.parse(params[2])).toEqual({ changed_fields: changes, reason: 'Sửa mã thiết bị' });
  });
});


describe('IoT audit request IP', () => {
  it('uses isolated, normalized request IPs for concurrent device changes', async () => {
    const calls: Array<{ sql: string; params: unknown[] }> = [];
    const em = { query: jest.fn(async (sql, params) => { calls.push({ sql, params }); }) } as never;
    const repo = new IotAuditRepository();
    await Promise.all([
      auditRequestContext.run({ ipAddress: '::ffff:192.168.1.10' }, async () => {
        await Promise.resolve();
        await repo.logDeviceUpdate(em, { userId: 'u1', deviceId: 'd1', changes: {}, reason: 'Sửa cấu hình' });
      }),
      auditRequestContext.run({ ipAddress: '192.168.1.11' }, async () => {
        await Promise.resolve();
        await repo.logAssignRoom(em, { userId: 'u2', deviceId: 'd2', oldRoomId: null, newRoomId: 'room-1' });
      }),
    ]);
    expect(calls.find(c => c.params[0] === 'u1')?.params.at(-1)).toBe('192.168.1.10');
    expect(calls.find(c => c.params[0] === 'u2')?.params.at(-1)).toBe('192.168.1.11');
    calls.forEach(call => {
      expect(call.sql).toContain('ip_address');
      expect(call.sql).toContain('$4');
    });
  });

  it('keeps IP null for background tasks without a request', async () => {
    const query = jest.fn().mockResolvedValue(undefined);
    await new IotAuditRepository().logDeviceStatusChanges({ query } as never, [{
      userId: null, deviceId: 'd1', action: 'auto_offline', oldStatus: 'online', newStatus: 'offline',
    }]);
    expect(query.mock.calls[0][0]).toContain("r->'meta', $2");
    expect(query.mock.calls[0][1][1]).toBeNull();
  });
});
