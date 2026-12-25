import { Reflector } from '@nestjs/core';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { IvssDeviceEventSnapshotController } from './ivss-device-event-snapshot.controller.js';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard.js';
import { PermissionsGuard } from '../../auth/guards/permissions.guard.js';
import {
  ANY_PERMISSIONS_KEY,
  PERMISSIONS_KEY,
} from '../../auth/decorators/require-permissions.decorator.js';

/**
 * RBAC metadata (F-F fix) — xác nhận route snapshot dùng ĐÚNG
 * JwtAuthGuard gốc (chỉ header Bearer; trước đây từng dùng guard nhận ?token=, đã bỏ)
 * controller riêng). Người xem nhật ký xem mọi ảnh; người chỉ có `ivss.snapshot.read.self`
 * vào được route nhưng service giới hạn ở ảnh của chính họ.
 */
describe('IvssDeviceEventSnapshotController — RBAC metadata (F-F fix)', () => {
  const reflector = new Reflector();

  it('mở cho người xem nhật ký hoặc người xem ảnh của chính mình', () => {
    const perms = reflector.get<string[]>(
      ANY_PERMISSIONS_KEY,
      IvssDeviceEventSnapshotController,
    );
    expect(perms).toEqual(['ivss.access_log.read', 'ivss.snapshot.read.self']);
  });

  it('gắn JwtAuthGuard gốc (chỉ header, KHÔNG ?token=) + PermissionsGuard', () => {
    const guards = (Reflect.getMetadata(
      GUARDS_METADATA,
      IvssDeviceEventSnapshotController,
    ) ?? []) as unknown[];
    expect(guards).toEqual(
      expect.arrayContaining([JwtAuthGuard, PermissionsGuard]),
    );
  });

  it('snapshot: không tự đặt permission riêng đè lên class', () => {
    const handler = (
      IvssDeviceEventSnapshotController.prototype as Record<string, unknown>
    )['snapshot'] as (...args: unknown[]) => unknown;
    expect(handler).toBeDefined();
    const perms = reflector.get<string[]>(PERMISSIONS_KEY, handler);
    expect(perms).toBeUndefined();
  });
});
