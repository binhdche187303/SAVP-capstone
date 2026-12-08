import * as crypto from 'crypto';
import { ConfigService } from '@nestjs/config';
import { StorageService } from './storage.service';

const SECRET = 'test-media-download-secret-123456';

function buildService(ttl = 120): StorageService {
  const config = {
    get: (key: string, def?: unknown) => {
      if (key === 'MEDIA_DOWNLOAD_TOKEN_SECRET') return SECRET;
      if (key === 'MEDIA_DOWNLOAD_TOKEN_TTL_SECONDS') return ttl;
      return def;
    },
  } as unknown as ConfigService;
  return new StorageService(config);
}

function sign(payload: string): string {
  const hmac = crypto
    .createHmac('sha256', SECRET)
    .update(payload, 'utf8')
    .digest('hex');
  return Buffer.from(payload + '.' + hmac).toString('base64url');
}

describe('StorageService — link ký tải file (v2: phạm vi + nonce)', () => {
  it('sinh và kiểm tra lại được token, kèm nonce và hạn', () => {
    const svc = buildService();
    const { token } = svc.generateSignedDownloadToken('file-1');
    const r = svc.verifySignedDownloadToken(token);
    expect(r?.mediaFileId).toBe('file-1');
    expect(r?.nonce).toMatch(/^[0-9a-f]{32}$/);
    expect(r!.expiresAtMs).toBeGreaterThan(Date.now());
    expect(r!.expiresAtMs).toBeLessThanOrEqual(Date.now() + 120_000);
  });

  it('mỗi lần sinh có nonce khác nhau', () => {
    const svc = buildService();
    const a = svc.verifySignedDownloadToken(
      svc.generateSignedDownloadToken('file-1').token,
    );
    const b = svc.verifySignedDownloadToken(
      svc.generateSignedDownloadToken('file-1').token,
    );
    expect(a?.nonce).not.toBe(b?.nonce);
  });

  it('không cho caller kéo dài quá thời hạn cấu hình', () => {
    const svc = buildService(120);
    const { token } = svc.generateSignedDownloadToken('file-1', 3600);
    const r = svc.verifySignedDownloadToken(token);
    expect(r!.expiresAtMs).toBeLessThanOrEqual(Date.now() + 120_000);
  });

  it('từ chối token định dạng cũ (không phạm vi, không nonce)', () => {
    const svc = buildService();
    const old = sign(`file-1|${Date.now() + 60_000}`);
    expect(svc.verifySignedDownloadToken(old)).toBeNull();
  });

  it('từ chối token sai phạm vi', () => {
    const svc = buildService();
    const bad = sign(
      `v2|media:write|file-1|${Date.now() + 60_000}|${'a'.repeat(32)}`,
    );
    expect(svc.verifySignedDownloadToken(bad)).toBeNull();
  });

  it('từ chối token bị sửa (chữ ký không khớp)', () => {
    const svc = buildService();
    const { token } = svc.generateSignedDownloadToken('file-1');
    const decoded = Buffer.from(token, 'base64url').toString('utf8');
    const tampered = Buffer.from(
      decoded.replace('file-1', 'file-2'),
    ).toString('base64url');
    expect(svc.verifySignedDownloadToken(tampered)).toBeNull();
  });

  it('từ chối chuỗi rác', () => {
    const svc = buildService();
    expect(svc.verifySignedDownloadToken('')).toBeNull();
    expect(svc.verifySignedDownloadToken('not-a-token')).toBeNull();
  });
});
