import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { StorageService } from './storage.service';
import { isEncryptedBlob } from '../../common/utils/pii-crypto.util';

/** ISO F12 — ảnh sinh trắc (face-profiles/) mã hoá khi ghi, đọc ra tự giải mã; thư mục khác không đổi. */
describe('StorageService — mã hoá ảnh sinh trắc khi lưu (ISO F12)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'savp-f12-'));
  const prevKey = process.env.PII_ENCRYPTION_KEY;
  const svc = new StorageService({
    get: (k: string, d?: unknown) => ({ STORAGE_DRIVER: 'local', STORAGE_LOCAL_PATH: dir } as Record<string, unknown>)[k] ?? d,
  } as never);
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2000, 7)]);

  beforeEach(() => { process.env.PII_ENCRYPTION_KEY = 'k'.repeat(48); });
  afterAll(() => {
    process.env.PII_ENCRYPTION_KEY = prevKey;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('face-profiles/: trên đĩa là bản mã, đọc ra đúng ảnh gốc (getFile, downloadFile, stream, size, range)', async () => {
    const r = await svc.saveFile({ buffer: jpeg, originalName: 'a.jpg', folder: 'face-profiles' });
    const onDisk = fs.readFileSync(path.join(dir, r.storageKey));
    expect(isEncryptedBlob(onDisk)).toBe(true);
    expect(onDisk.includes(jpeg.subarray(0, 64))).toBe(false);
    expect(r.sizeBytes).toBe(jpeg.length);
    expect(svc.getFile(r.storageKey).equals(jpeg)).toBe(true);
    expect((await svc.downloadFile(r.storageKey)).equals(jpeg)).toBe(true);
    expect(await svc.getObjectSize(r.storageKey)).toBe(jpeg.length);
    const chunks: Buffer[] = [];
    for await (const c of (await svc.getObjectStream(r.storageKey, 0, 3)) as AsyncIterable<Buffer>) chunks.push(Buffer.from(c));
    expect(Buffer.concat(chunks).equals(jpeg.subarray(0, 4))).toBe(true);
  });

  it('thư mục khác (avatars/) giữ nguyên; file cũ chưa mã hoá vẫn đọc được', async () => {
    const r = await svc.saveFile({ buffer: jpeg, originalName: 'a.jpg', folder: 'avatars' });
    expect(fs.readFileSync(path.join(dir, r.storageKey)).equals(jpeg)).toBe(true);
    fs.mkdirSync(path.join(dir, 'face-profiles'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'face-profiles/old.jpg'), jpeg);
    expect(svc.getFile('face-profiles/old.jpg').equals(jpeg)).toBe(true);
  });

  it('chưa cấu hình khoá → vẫn lưu được (không mã hoá), không chặn nghiệp vụ', async () => {
    delete process.env.PII_ENCRYPTION_KEY;
    const r = await svc.saveFile({ buffer: jpeg, originalName: 'a.jpg', folder: 'face-profiles' });
    expect(fs.readFileSync(path.join(dir, r.storageKey)).equals(jpeg)).toBe(true);
  });

  it('sai khoá → không đọc được (không trả rác)', async () => {
    const r = await svc.saveFile({ buffer: jpeg, originalName: 'a.jpg', folder: 'face-profiles' });
    process.env.PII_ENCRYPTION_KEY = 'z'.repeat(48);
    expect(() => svc.getFile(r.storageKey)).toThrow();
  });
});
