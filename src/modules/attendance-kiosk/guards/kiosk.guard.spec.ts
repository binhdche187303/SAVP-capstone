import { ExecutionContext, HttpException } from '@nestjs/common';
import type { AttendanceKioskRepository } from '../attendance-kiosk.repository.js';
import {
  generateLinkToken,
  hashLinkToken,
} from '../../meeting-live/utils/live-secret.util.js';
import { generateKioskCode } from '../utils/kiosk-code.util.js';
import { KioskGuard } from './kiosk.guard.js';

const TOKEN = generateLinkToken();
const MAY_A = generateLinkToken();
const MAY_B = generateLinkToken();

/** Kho giả giữ đúng luật của DB: chỉ gắn được khi chưa có máy nào. */
function setup(deviceHash: string | null = null, token = TOKEN) {
  const row = {
    id: 'k1',
    name: 'Máy A101',
    roomId: 'r1',
    roomName: 'A101',
    deviceHash,
  };
  const repo = {
    findByTokenHash: jest.fn((hash: string) =>
      Promise.resolve(hash === hashLinkToken(token) ? { ...row } : null),
    ),
    pairDevice: jest.fn((_id: string, hash: string) => {
      if (row.deviceHash) return Promise.resolve(false);
      row.deviceHash = hash;
      return Promise.resolve(true);
    }),
    touch: jest.fn(() => Promise.resolve()),
  };
  const guard = new KioskGuard(repo as unknown as AttendanceKioskRepository);
  const call = async (authorization?: string) => {
    const req: { headers: object; kiosk?: unknown } = {
      headers: { authorization },
    };
    const ctx = {
      switchToHttp: () => ({ getRequest: () => req }),
    } as unknown as ExecutionContext;
    try {
      await guard.canActivate(ctx);
      return { kiosk: req.kiosk };
    } catch (e) {
      const err = e as HttpException;
      const body = err.getResponse() as { error: { code: string } };
      return { status: err.getStatus(), code: body.error.code };
    }
  };
  return { repo, row, call };
}

describe('KioskGuard', () => {
  it.each([
    undefined,
    '',
    'Bearer ',
    `Bearer ${TOKEN}`,
    `Bearer ${TOKEN}.`,
    `Bearer ${TOKEN}.ngan`,
    `Bearer abcd234.${MAY_A}`,
    `Bearer abcd23456.${MAY_A}`,
    `Bearer ${TOKEN}.${MAY_A}.${MAY_A}`,
    `Basic ${TOKEN}.${MAY_A}`,
  ])('thiếu hoặc sai dạng (%s) → KIOSK_INVALID, không hỏi DB', async (auth) => {
    const { call, repo } = setup();
    expect(await call(auth)).toEqual({ status: 401, code: 'KIOSK_INVALID' });
    expect(repo.findByTokenHash).not.toHaveBeenCalled();
  });

  it('link không tồn tại hoặc đã thu hồi → KIOSK_INVALID', async () => {
    const { call } = setup();
    expect(await call(`Bearer ${generateLinkToken()}.${MAY_A}`)).toEqual({
      status: 401,
      code: 'KIOSK_INVALID',
    });
  });

  it('lần đầu mở: gắn link với máy đó, chỉ lưu hash', async () => {
    const { call, row, repo } = setup();
    expect(await call(`Bearer ${TOKEN}.${MAY_A}`)).toEqual({
      kiosk: { id: 'k1', name: 'Máy A101', roomId: 'r1', roomName: 'A101' },
    });
    expect(row.deviceHash).toBe(hashLinkToken(MAY_A));
    expect(repo.touch).toHaveBeenCalledWith('k1');
  });

  it('mã ngắn: gõ thường hay hoa đều vào được, vẫn chỉ một máy dùng được', async () => {
    const code = generateKioskCode();
    const { call } = setup(null, code);
    expect(await call(`Bearer ${code}.${MAY_A}`)).toHaveProperty('kiosk');
    expect(await call(`Bearer ${code.toUpperCase()}.${MAY_A}`)).toHaveProperty(
      'kiosk',
    );
    expect(await call(`Bearer ${code}.${MAY_B}`)).toEqual({
      status: 403,
      code: 'KIOSK_OTHER_DEVICE',
    });
  });

  it('máy cũ mở lại: vào được, không gắn lại', async () => {
    const { call, repo } = setup(hashLinkToken(MAY_A));
    expect(await call(`Bearer ${TOKEN}.${MAY_A}`)).toHaveProperty('kiosk');
    expect(repo.pairDevice).not.toHaveBeenCalled();
  });

  it('máy khác mở link: bị từ chối, máy cũ vẫn chạy', async () => {
    const { call } = setup(hashLinkToken(MAY_A));
    expect(await call(`Bearer ${TOKEN}.${MAY_B}`)).toEqual({
      status: 403,
      code: 'KIOSK_OTHER_DEVICE',
    });
    expect(await call(`Bearer ${TOKEN}.${MAY_A}`)).toHaveProperty('kiosk');
  });

  it('hai máy mở cùng lúc: chỉ một máy được', async () => {
    const { call } = setup();
    const results = await Promise.all([
      call(`Bearer ${TOKEN}.${MAY_A}`),
      call(`Bearer ${TOKEN}.${MAY_B}`),
    ]);
    expect(results.filter((r) => 'kiosk' in r)).toHaveLength(1);
    expect(results).toContainEqual({ status: 403, code: 'KIOSK_OTHER_DEVICE' });
  });

  it('cùng một máy gọi hai lượt đầu song song: cả hai vào được', async () => {
    const { call } = setup();
    const results = await Promise.all([
      call(`Bearer ${TOKEN}.${MAY_A}`),
      call(`Bearer ${TOKEN}.${MAY_A}`),
    ]);
    expect(results.every((r) => 'kiosk' in r)).toBe(true);
  });

  it('không ghi được giờ hoạt động thì máy vẫn chạy', async () => {
    const { call, repo } = setup(hashLinkToken(MAY_A));
    repo.touch.mockRejectedValue(new Error('DB'));
    expect(await call(`Bearer ${TOKEN}.${MAY_A}`)).toHaveProperty('kiosk');
  });
});
