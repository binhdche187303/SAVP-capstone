/**
 * ISO F15 — gỡ xác thực 2 lớp của 1 tài khoản khi mất điện thoại và không còn quản trị nào đăng nhập được.
 *   node scripts/iso/reset-mfa.cjs <email>
 * Lần đăng nhập sau người đó sẽ quét QR đăng ký lại. Có ghi audit `auth.mfa.reset`.
 */
require('dotenv').config({ quiet: true });
const { Client } = require('pg');

(async () => {
  const email = (process.argv[2] || '').trim().toLowerCase();
  if (!email) { console.log('Dùng: node scripts/iso/reset-mfa.cjs <email>'); process.exit(1); }
  const db = new Client({
    host: process.env.DB_HOST, port: Number(process.env.DB_PORT || 5432),
    user: process.env.DB_USERNAME, password: process.env.DB_PASSWORD, database: process.env.DB_DATABASE,
    ssl: process.env.DB_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
  });
  await db.connect();
  const r = await db.query(
    `UPDATE users SET mfa_totp_secret_enc = NULL, mfa_enabled_at = NULL, mfa_last_step = NULL
      WHERE lower(email) = $1 RETURNING id`, [email]);
  if (r.rowCount === 0) { console.log('Không thấy tài khoản', email); await db.end(); process.exit(1); }
  await db.query(
    `INSERT INTO audit_logs (user_id, action_type, entity_type, entity_id, new_value_json, severity)
     VALUES (NULL, 'auth.mfa.reset', 'user', $1, $2::jsonb, 'warning')`,
    [r.rows[0].id, JSON.stringify({ targetUserId: r.rows[0].id, via: 'cli' })]);
  console.log('Đã gỡ xác thực 2 lớp cho', email);
  await db.end();
})().catch((e) => { console.error(e.message); process.exit(1); });
