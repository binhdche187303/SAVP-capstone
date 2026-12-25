/**
 * Đặt khóa PII mới sau khi mất khóa cũ: mã hóa lại số CCCD/hộ chiếu của khách bằng khóa đang có trong .env.
 * Số gốc lấy từ bản sao lưu TRƯỚC khi mã hóa (19/12/2026), truyền thẳng qua ống dẫn, không ghi ra đĩa, không in ra.
 *
 *   pg_restore --data-only -t visitors -f - ~/backup_truoc_ISO_2026-12-19.dump | node scripts/iso/doi-khoa-cccd.cjs
 *   ... | node scripts/iso/doi-khoa-cccd.cjs --apply
 *
 * Chạy SAU `npm run build` và SAU khi đã thêm PII_ENCRYPTION_KEY vào .env. Mặc định chỉ đếm; chạy lại nhiều lần được.
 * Khách tạo sau bản sao lưu mà số đã mã hóa bằng khóa cũ thì không lấy lại được: --apply bỏ phần mã hóa cũ
 * (vẫn giữ 4 số cuối, bản mã hóa cũ cất ở bảng visitors_khoa_cu) để hệ thống nhận lại số khi khách khai lần sau.
 */
require('dotenv').config({ quiet: true });
const path = require('path');
const readline = require('readline');
const { Client } = require('pg');
const { protectIdNumber, decryptPii, hasPiiKey } = require(path.resolve('dist/common/utils/pii-crypto.util.js'));

const apply = process.argv.includes('--apply');
const stop = (m) => { console.error(m); process.exit(1); };
if (!hasPiiKey()) stop('Thiếu PII_ENCRYPTION_KEY trong .env — dừng.');
if (process.stdin.isTTY) stop('Chưa có dữ liệu bản sao lưu ở đầu vào. Xem cách chạy ở đầu file.');

const UNESCAPE = { b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', '\\': '\\' };
const cell = (v) => (v === undefined || v === '\\N' ? null : v.replace(/\\(.)/g, (_, c) => UNESCAPE[c] ?? c));
const readable = (enc) => { try { decryptPii(enc); return true; } catch { return false; } };

/** Đọc khối COPY của bảng visitors: id → số gốc. */
async function readBackup() {
  const out = new Map();
  let cols = null, seen = false;
  for await (const line of readline.createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    if (cols) {
      if (line === '\\.') { cols = null; continue; }
      const f = line.split('\t');
      const no = cell(f[cols.indexOf('id_number')]);
      if (no) out.set(f[cols.indexOf('id')], no);
      continue;
    }
    const m = line.match(/^COPY (?:public\.)?"?visitors"? \((.+)\) FROM stdin;$/);
    if (m) { cols = m[1].split(',').map((c) => c.trim().replace(/"/g, '')); seen = true; }
  }
  if (!seen) stop('Không thấy bảng visitors trong bản sao lưu — dừng, chưa đổi gì.');
  return out;
}

(async () => {
  const backup = await readBackup();
  const db = new Client({
    host: process.env.DB_HOST, port: Number(process.env.DB_PORT || 5432), user: process.env.DB_USERNAME,
    password: process.env.DB_PASSWORD, database: process.env.DB_DATABASE, ssl: process.env.DB_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
  });
  await db.connect();
  await db.query('BEGIN');
  const { rows } = await db.query(
    `SELECT id, id_number, id_number_enc, id_number_last4, deleted_at FROM visitors
      WHERE id_number_enc IS NOT NULL OR id_number IS NOT NULL ORDER BY created_at, id FOR UPDATE`);
  // Giữ lại bản mã hóa cũ: nếu sau này tìm thấy khóa cũ thì vẫn giải mã được.
  await db.query(`CREATE TABLE IF NOT EXISTS visitors_khoa_cu (
    id uuid PRIMARY KEY, id_number_enc text NOT NULL, id_number_last4 varchar(4), saved_at timestamptz NOT NULL DEFAULT now())`);
  const n = { ok: 0, restored: 0, lost: 0, mismatch: 0, duplicate: 0 };
  const todo = [];
  for (const r of rows) {
    if (r.id_number_enc && readable(r.id_number_enc)) { n.ok++; continue; }
    todo.push(r);
    if (r.id_number_enc) {
      await db.query(`INSERT INTO visitors_khoa_cu (id, id_number_enc, id_number_last4) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
        [r.id, r.id_number_enc, r.id_number_last4]);
    }
  }
  // Trùng số giấy tờ hoặc số điện thoại (chỉ mục duy nhất) thì bỏ qua đúng dòng đó.
  for (const r of todo) {
    const plain = r.id_number ?? backup.get(r.id) ?? null;
    const p = plain ? protectIdNumber(plain) : null;
    const usable = p && (r.id_number || !r.id_number_last4 || p.last4 === r.id_number_last4);
    if (p && !usable) n.mismatch++; // khách đã đổi số sau bản sao lưu: không ghi đè bằng số cũ
    const set = (enc, hash, last4) => db.query(
      `UPDATE visitors SET id_number_enc = $2, id_number_hash = $3, id_number_last4 = $4, id_number = NULL WHERE id = $1`,
      [r.id, enc, hash, last4]);
    await db.query('SAVEPOINT s');
    try {
      if (usable) { await set(p.enc, p.hash, p.last4); n.restored++; }
      else { await set(null, null, r.id_number_last4); n.lost++; }
    } catch (e) {
      if (e.code !== '23505') throw e;
      await db.query('ROLLBACK TO SAVEPOINT s');
      n.duplicate++;
    }
    await db.query('RELEASE SAVEPOINT s');
  }
  await db.query(apply ? 'COMMIT' : 'ROLLBACK');
  await db.end();
  console.log(`${apply ? 'ĐÃ ĐỔI KHÓA' : 'Chạy thử, chưa đổi gì'}: lấy lại được ${n.restored} | không lấy lại được ${n.lost}` +
    ` (trong đó ${n.mismatch} khách đã đổi số sau bản sao lưu) | trùng số nên giữ nguyên ${n.duplicate} | đã đúng khóa mới ${n.ok}` +
    ` | khách có số trong bản sao lưu ${backup.size}`);
  if (!apply) console.log('Chạy lại với --apply để đổi thật.');
})().catch((e) => { console.error('Lỗi, chưa đổi gì:', e.message); process.exit(1); });
