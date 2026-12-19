import type { NextFunction, Request, Response } from 'express';
import type { DataSource } from 'typeorm';

const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX = 5000;

/**
 * ISO F01: thư mục `/uploads/avatars` được phục vụ công khai. Ảnh sinh trắc cũ từng bị lưu nhầm vào
 * `avatars/` (trước khi tách sang `face-profiles/`) → chặn 404 mọi file là ảnh hồ sơ khuôn mặt,
 * trừ khi chính file đó đang là ảnh đại diện của người dùng. Kết quả tra được nhớ 10 phút.
 */
export function biometricStaticGuard(dataSource: DataSource) {
  const cache = new Map<string, { blocked: boolean; at: number }>();
  return async (req: Request, res: Response, next: NextFunction) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    let name: string;
    try {
      name = decodeURIComponent(req.path.replace(/^\/+/, ''));
    } catch {
      return res.status(404).end();
    }
    if (!name || name.includes('/') || name.includes('..')) return next();
    const key = `avatars/${name}`;
    const hit = cache.get(key);
    let blocked: boolean;
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
      blocked = hit.blocked;
    } else {
      try {
        const rows: unknown[] = await dataSource.query(
          `SELECT 1
             FROM media_files m
            WHERE m.storage_key = $1
              AND m.related_entity_type = 'face_profile'
              AND NOT EXISTS (
                    SELECT 1 FROM users u
                     WHERE u.avatar_url IS NOT NULL
                       AND right(u.avatar_url, length($1)) = $1)
            LIMIT 1`,
          [key],
        );
        blocked = rows.length > 0;
      } catch {
        // Không tra được DB thì chặn cho an toàn (ảnh đại diện tạm thời không hiện, không lộ sinh trắc).
        return res.status(404).end();
      }
      if (cache.size >= CACHE_MAX) cache.clear();
      cache.set(key, { blocked, at: Date.now() });
    }
    if (blocked) return res.status(404).end();
    return next();
  };
}
