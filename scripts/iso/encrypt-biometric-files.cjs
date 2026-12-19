/**
 * ISO F12 — mã hoá các ảnh sinh trắc CŨ đang nằm rõ trong <STORAGE_LOCAL_PATH>/face-profiles/.
 * (Ảnh mới đã được BE mã hoá ngay khi lưu.) Dùng đúng thuật toán/khoá của BE (dist), nên chạy SAU `npm run build`.
 *
 *   node scripts/iso/encrypt-biometric-files.cjs            # chạy thử: chỉ đếm
 *   node scripts/iso/encrypt-biometric-files.cjs --apply    # mã hoá thật
 *
 * An toàn: mã hoá → giải mã thử so khớp → ghi file tạm → rename (không để file dở dang). File đã mã hoá thì bỏ qua,
 * chạy lại bao nhiêu lần cũng được. Cần PII_ENCRYPTION_KEY trong .env (cùng khoá với F13).
 */
require('dotenv').config({ quiet: true });
const fs = require('fs');
const path = require('path');
const { encryptBlob, decryptBlobIfNeeded, isEncryptedBlob, hasPiiKey } = require(path.resolve('dist/common/utils/pii-crypto.util.js'));

const apply = process.argv.includes('--apply');
if (!hasPiiKey()) {
  console.error('Thiếu PII_ENCRYPTION_KEY trong .env — dừng.');
  process.exit(1);
}
if ((process.env.STORAGE_DRIVER || 'local') !== 'local') {
  console.error(`STORAGE_DRIVER=${process.env.STORAGE_DRIVER}: script chỉ hỗ trợ local — dừng.`);
  process.exit(1);
}
const root = path.resolve(process.env.STORAGE_LOCAL_PATH || './uploads', 'face-profiles');
if (!fs.existsSync(root)) {
  console.log('Không có thư mục', root, '— không có gì để làm.');
  process.exit(0);
}

const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? walk(path.join(d, e.name)) : e.isFile() && !e.name.endsWith('.tmp-enc') ? [path.join(d, e.name)] : []);

let total = 0, already = 0, done = 0, failed = 0;
for (const file of walk(root)) {
  total++;
  try {
    const plain = fs.readFileSync(file);
    if (isEncryptedBlob(plain)) { already++; continue; }
    if (!apply) { done++; continue; }
    const enc = encryptBlob(plain);
    if (!decryptBlobIfNeeded(enc).equals(plain)) throw new Error('kiểm tra giải mã không khớp');
    const tmp = file + '.tmp-enc';
    fs.writeFileSync(tmp, enc, { mode: fs.statSync(file).mode });
    fs.renameSync(tmp, file);
    done++;
  } catch (e) {
    failed++;
    console.error('Lỗi', path.relative(root, file), e.message);
  }
}
console.log(`${apply ? 'ĐÃ MÃ HOÁ' : 'Sẽ mã hoá (chạy thử)'}: ${done} | đã mã hoá từ trước: ${already} | lỗi: ${failed} | tổng file: ${total}`);
if (!apply && done > 0) console.log('Chạy lại với --apply để mã hoá thật.');
process.exit(failed ? 1 : 0);
