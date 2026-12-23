import { HttpException } from '@nestjs/common';
import type { AuditLogsService } from '../../administration/services/audit-logs.service.js';
import {
  hashLinkToken,
  LINK_TOKEN_REGEX,
} from '../../meeting-live/utils/live-secret.util.js';
import type { AttendanceKioskRepository } from '../attendance-kiosk.repository.js';
import { KioskAdminService } from './kiosk-admin.service.js';

const setup = () => {
  const repo = {
    roomName: jest.fn((id: string) =>
      Promise.resolve(id === 'r1' ? 'A101' : id === 'r2' ? 'A102' : null),
    ),
    insert: jest.fn(() => Promise.resolve('k1')),
    update: jest.fn(() => Promise.resolve(true)),
    remove: jest.fn(() => Promise.resolve(true)),
    renew: jest.fn(() => Promise.resolve(true)),
    revoke: jest.fn(() => Promise.resolve(true)),
    list: jest.fn(() => Promise.resolve([])),
  };
  const audit = { logSecurityEvent: jest.fn(() => Promise.resolve()) };
  const service = new KioskAdminService(
    repo as unknown as AttendanceKioskRepository,
    audit as unknown as AuditLogsService,
  );
  return { repo, audit, service };
};
const codeOf = (p: Promise<unknown>) =>
  p.then(
    () => 'ok',
    (e: HttpException) =>
      (e.getResponse() as { error: { code: string } }).error.code,
  );

describe('KioskAdminService', () => {
  it('tạo máy: trả chuỗi link một lần, DB chỉ nhận hash', async () => {
    const { service, repo } = setup();
    const input = { name: 'Máy 1', roomId: 'r1', note: 'Webcam C930e' };
    const made = await service.create('u1', input);
    expect(made).toMatchObject({
      id: 'k1',
      name: 'Máy 1',
      roomId: 'r1',
      roomName: 'A101',
    });
    expect(made.token).toMatch(LINK_TOKEN_REGEX);
    expect(repo.insert).toHaveBeenCalledWith({
      name: 'Máy 1',
      roomId: 'r1',
      note: 'Webcam C930e',
      tokenHash: hashLinkToken(made.token),
      createdBy: 'u1',
    });
  });

  it('tạo lại link: chuỗi mới khác, DB nhận hash mới', async () => {
    const { service, repo } = setup();
    const a = await service.renew('u1', 'k1');
    const b = await service.renew('u1', 'k1');
    expect(a.token).not.toBe(b.token);
    expect(repo.renew).toHaveBeenLastCalledWith('k1', hashLinkToken(b.token));
  });

  it('phòng không tồn tại → KIOSK_ROOM_NOT_FOUND, không ghi gì', async () => {
    const { service, repo, audit } = setup();
    expect(
      await codeOf(
        service.create('u1', { name: 'x', roomId: 'la', note: null }),
      ),
    ).toBe('KIOSK_ROOM_NOT_FOUND');
    expect(
      await codeOf(
        service.update('u1', 'k1', { name: 'x', roomId: 'la', note: null }),
      ),
    ).toBe('KIOSK_ROOM_NOT_FOUND');
    expect(repo.insert).not.toHaveBeenCalled();
    expect(repo.update).not.toHaveBeenCalled();
    expect(audit.logSecurityEvent).not.toHaveBeenCalled();
  });

  it('máy không tồn tại hoặc đã thu hồi → KIOSK_NOT_FOUND, không ghi nhật ký', async () => {
    const { service, repo, audit } = setup();
    repo.update.mockResolvedValue(false);
    repo.remove.mockResolvedValue(false);
    repo.renew.mockResolvedValue(false);
    repo.revoke.mockResolvedValue(false);
    for (const p of [
      service.update('u1', 'k9', { name: 'x', roomId: 'r1', note: null }),
      service.remove('u1', 'k9'),
      service.renew('u1', 'k9'),
      service.revoke('u1', 'k9'),
    ]) {
      expect(await codeOf(p)).toBe('KIOSK_NOT_FOUND');
    }
    expect(audit.logSecurityEvent).not.toHaveBeenCalled();
  });

  it('mỗi thao tác có một dòng nhật ký, không chứa chuỗi link hay hash', async () => {
    const { service, audit } = setup();
    const input = { name: 'Máy 1', roomId: 'r1', note: null };
    const made = await service.create('u1', input);
    await service.update('u1', 'k1', { ...input, roomId: 'r2' });
    const renewed = await service.renew('u1', 'k1');
    await service.revoke('u1', 'k1');
    await service.remove('u1', 'k1');
    const calls = audit.logSecurityEvent.mock.calls as unknown as [
      { actionType: string; entityType: string; entityId: string },
    ][];
    expect(calls.map(([c]) => c.actionType)).toEqual([
      'attendance_kiosk_created',
      'attendance_kiosk_updated',
      'attendance_kiosk_renewed',
      'attendance_kiosk_revoked',
      'attendance_kiosk_deleted',
    ]);
    const text = JSON.stringify(calls);
    for (const t of [made.token, renewed.token]) {
      expect(text).not.toContain(t);
      expect(text).not.toContain(hashLinkToken(t));
    }
  });
});
