import { BiometricPurgeService } from './biometric-purge.service.js';

const make = (media: unknown[], opts: { attempts?: number; deleteFails?: boolean } = {}) => {
  const query = jest.fn(async (sql: string) => {
    if (sql.includes('FROM face_profiles WHERE id = $1 AND deleted_at IS NOT NULL'))
      return [{ user_id: 'u1', primary_image_file_id: 'm1', attempts: opts.attempts ?? 0 }];
    if (sql.includes('FROM media_files m')) return media;
    if (sql.includes('pending_devices')) return [{ pending_devices: 0 }];
    return [];
  });
  const storage = {
    deleteFile: jest.fn(async () => {
      if (opts.deleteFails) throw new Error('disk');
    }),
  };
  const svc = new BiometricPurgeService(
    { query } as never,
    storage as never,
    { deleteImage: jest.fn() } as never,
    { get: () => true } as never,
  );
  return { svc, query, storage };
};
const row = (id: string, extra: Record<string, unknown> = {}) => ({
  id, storage_key: `face-profiles/${id}.jpg`, storage_provider: 'local', is_avatar: false, shared: false, ...extra,
});

describe('BiometricPurgeService (ISO F06)', () => {
  it('xoá file, đánh dấu media đã xoá, trạng thái done + audit', async () => {
    const { svc, query, storage } = make([row('m1'), row('m2')]);
    const r = await svc.purgeFaceProfile('fp1');
    expect(r).toMatchObject({ status: 'done', deletedFiles: 2 });
    expect(storage.deleteFile).toHaveBeenCalledTimes(2);
    expect(query.mock.calls.some(([s]) => s.includes('UPDATE media_files'))).toBe(true);
    expect(query.mock.calls.some(([s]) => s.includes("'biometric.purge'"))).toBe(true);
  });

  it('giữ file đang là ảnh đại diện và file hồ sơ khác còn dùng', async () => {
    const { svc, storage } = make([row('m1', { is_avatar: true }), row('m2', { shared: true })]);
    const r = await svc.purgeFaceProfile('fp1');
    expect(storage.deleteFile).not.toHaveBeenCalled();
    expect(r).toMatchObject({ status: 'done', keptAsAvatar: 1, deletedFiles: 0 });
  });

  it('xoá lỗi → pending (chưa audit), quá số lần thử → failed', async () => {
    const a = make([row('m1')], { deleteFails: true });
    expect((await a.svc.purgeFaceProfile('fp1')).status).toBe('pending');
    expect(a.query.mock.calls.some(([s]) => s.includes("'biometric.purge'"))).toBe(false);
    const b = make([row('m1')], { deleteFails: true, attempts: 9 });
    expect((await b.svc.purgeFaceProfile('fp1')).status).toBe('failed');
  });
});
