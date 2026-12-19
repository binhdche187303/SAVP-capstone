/**
 * ISO F01 — dời ảnh sinh trắc cũ ra khỏi thư mục công khai `uploads/avatars/` sang `uploads/face-profiles/`.
 *
 * Chạy trong thư mục BE (đọc .env):
 *   node scripts/iso/move-biometric-files.cjs            # xem trước, không đổi gì
 *   node scripts/iso/move-biometric-files.cjs --apply    # thực hiện
 *
 * - Chỉ xử lý media_files gắn hồ sơ khuôn mặt (related_entity_type='face_profile'), lưu local, key `avatars/...`.
 * - File đang là ảnh đại diện của người dùng (users.avatar_url trỏ tới) → SAO CHÉP (ảnh đại diện vẫn hiện),
 *   còn lại → DI CHUYỂN. Cập nhật storage_key, xoá file_url (không còn đường dẫn công khai).
 * - Chạy lại nhiều lần an toàn: dòng đã dời không còn key `avatars/...`.
 */
require('dotenv').config({ quiet: true });
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');

const APPLY = process.argv.includes('--apply');
const ROOT = path.resolve(process.cwd(), process.env.STORAGE_LOCAL_PATH || './uploads');
const TARGET = 'face-profiles';

(async () => {
  if ((process.env.STORAGE_DRIVER || 'local') !== 'local') {
    console.log('STORAGE_DRIVER không phải local → không có gì để dời.');
    return;
  }
  const db = new Client({
    host: process.env.DB_HOST, port: Number(process.env.DB_PORT || 5432),
    user: process.env.DB_USERNAME, password: process.env.DB_PASSWORD, database: process.env.DB_DATABASE,
    ssl: process.env.DB_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
  });
  await db.connect();
  const { rows } = await db.query(`
    SELECT m.id, m.storage_key,
           EXISTS (SELECT 1 FROM users u WHERE u.avatar_url IS NOT NULL
                     AND right(u.avatar_url, length(m.storage_key)) = m.storage_key) AS is_avatar
      FROM media_files m
     WHERE m.related_entity_type = 'face_profile'
       AND m.storage_key LIKE 'avatars/%'
     ORDER BY m.id`);
  fs.mkdirSync(path.join(ROOT, TARGET), { recursive: true });
  const stat = { total: rows.length, moved: 0, copied: 0, missing: 0, failed: 0 };
  for (const r of rows) {
    const src = path.join(ROOT, r.storage_key);
    const newKey = `${TARGET}/${path.basename(r.storage_key)}`;
    const dst = path.join(ROOT, newKey);
    if (!fs.existsSync(src)) { stat.missing++; continue; }
    if (!APPLY) { r.is_avatar ? stat.copied++ : stat.moved++; continue; }
    try {
      if (r.is_avatar) fs.copyFileSync(src, dst); else fs.renameSync(src, dst);
      try {
        await db.query(`UPDATE media_files SET storage_key = $2, file_url = NULL WHERE id = $1`, [r.id, newKey]);
      } catch (e) {
        if (r.is_avatar) fs.rmSync(dst, { force: true }); else fs.renameSync(dst, src);
        throw e;
      }
      r.is_avatar ? stat.copied++ : stat.moved++;
    } catch (e) {
      stat.failed++;
      console.error(`Lỗi ${r.id}: ${e.message}`);
    }
  }
  console.log(`${APPLY ? 'ĐÃ THỰC HIỆN' : 'XEM TRƯỚC (thêm --apply để chạy)'}:`, stat);
  await db.end();
})().catch((e) => { console.error(e); process.exit(1); });
