/*
 * Đo tải máy điểm danh: giả lập 1 → 5 → 10 → 20 máy cùng gửi ảnh khuôn mặt, ghi thời gian chờ từng mức.
 *
 * Chạy TRÊN SERVER, ở thư mục BE, NGOÀI GIỜ HỌP (lúc đo HGVision bận, camera có thể nhận diện chậm):
 *   node scripts/loadtest/do-tai-may-diem-danh.cjs --anh ~/mat.jpg
 *
 *   --anh      ảnh JPEG rõ mặt, tối đa 1 MB, của người ĐÃ đăng ký khuôn mặt
 *   --muc      các mức số máy, mặc định 1,5,10,20 (nhiều nhất 40)
 *   --giay     số giây đo mỗi mức, mặc định 45
 *   --nguong   thời gian chờ chấp nhận được (giây), mặc định 3
 *   --url      mặc định gọi thẳng BE trên máy này; đặt https://ten-mien để đo cả Caddy
 *   --van-chay vẫn chạy dù đang có họp thật
 *   --k6       đo bằng k6 (may-diem-danh.k6.js) thay cho Node; cần cài k6, hoặc đặt K6_BIN=đường dẫn tới k6
 *   --don      chỉ dọn dữ liệu đo còn sót rồi thoát
 *
 * Script tự tạo một phòng, một cuộc họp KHÔNG có người dự và các máy điểm danh, đều mang mã DOTAI-,
 * nên không ai bị ghi điểm danh; tự xóa hết khi xong, khi lỗi, khi bấm Ctrl+C và khi mất phiên SSH.
 * Chưa tính bước lưu ảnh của lượt điểm danh thành công (lượt đo dừng ở "không có trong danh sách").
 */
require('dotenv').config({ quiet: true });
const fs = require('fs');
const os = require('os');
const { join, resolve } = require('path');
const { spawn } = require('child_process');
const { createHash, randomBytes, randomUUID } = require('crypto');
const { Client } = require('pg');

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? fallback : process.argv[i + 1];
};
const has = (name) => process.argv.includes(`--${name}`);
const fail = (message) => {
  throw Object.assign(new Error(message), { expected: true });
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const seconds = (ms) => (ms / 1000).toFixed(2);
const percentile = (sorted, p) =>
  sorted[Math.max(0, Math.ceil(sorted.length * p) - 1)];

/** Trang máy điểm danh hiện kết quả 3 giây rồi mới quét người kế tiếp. */
const SHOW_RESULT_MS = 3000;
const REQUEST_TIMEOUT_MS = 30_000;
const STOP_P95_MS = 8000;

async function cleanUp(db) {
  await db.query('BEGIN');
  await db.query(`DELETE FROM attendance_kiosks WHERE name LIKE 'DOTAI-%'`);
  const m = await db.query(
    `DELETE FROM meetings WHERE meeting_code LIKE 'DOTAI-%' AND external_source IS NULL`,
  );
  await db.query(`DELETE FROM rooms WHERE room_code LIKE 'DOTAI-%'`);
  await db.query('COMMIT');
  return m.rowCount;
}

async function prepare(db, count, minutes) {
  const code = `DOTAI-${randomUUID().slice(0, 8)}`;
  const owner = await db.query(
    `SELECT u.id FROM users u WHERE u.deleted_at IS NULL AND (u.employee_code = 'SYS.VPDT' OR EXISTS (
       SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = u.id AND r.role_code = 'SYSTEM_ADMIN'))
      ORDER BY (u.employee_code = 'SYS.VPDT') DESC NULLS LAST LIMIT 1`,
  );
  if (!owner.rowCount)
    fail('Không tìm thấy tài khoản quản trị để đứng tên cuộc họp đo');
  const kiosks = Array.from({ length: count }, () => ({
    code: randomBytes(32).toString('base64url'),
    device: randomBytes(32).toString('base64url'),
  }));
  await db.query('BEGIN');
  const room = await db.query(
    `INSERT INTO rooms (room_code, room_name, is_active) VALUES ($1, $2, false) RETURNING id`,
    [code, `[ĐO TẢI] ${code}`],
  );
  await db.query(
    `INSERT INTO meetings (meeting_code, title, organizer_id, room_id, status, start_time, end_time, attendance_enabled)
     VALUES ($1, '[ĐO TẢI] Đang đo, tự xóa khi xong', $2, $3, 'in_progress', now() - interval '1 minute', now() + $4 * interval '1 minute', true)`,
    [code, owner.rows[0].id, room.rows[0].id, minutes],
  );
  for (const [i, k] of kiosks.entries()) {
    await db.query(
      `INSERT INTO attendance_kiosks (name, room_id, token_hash, device_hash) VALUES ($1, $2, $3, $4)`,
      [`${code}-${i + 1}`, room.rows[0].id, sha256(k.code), sha256(k.device)],
    );
  }
  await db.query('COMMIT');
  return kiosks;
}

async function scan(url, kiosk, image) {
  const body = new FormData();
  body.append('image', new Blob([image], { type: 'image/jpeg' }), 'kiosk.jpg');
  const from = performance.now();
  try {
    const res = await fetch(`${url}/api/v1/attendance-kiosk/scan`, {
      method: 'POST',
      headers: { authorization: `Bearer ${kiosk.code}.${kiosk.device}` },
      body,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const json = await res.json().catch(() => null);
    return {
      ms: performance.now() - from,
      outcome: res.ok ? json?.data?.outcome : undefined,
      error: res.ok ? null : (json?.error?.code ?? `HTTP ${res.status}`),
    };
  } catch (e) {
    const error = e.name === 'TimeoutError' ? 'quá 30 giây' : 'mất kết nối';
    return { ms: performance.now() - from, error };
  }
}

async function measure(url, kiosks, image, durationMs, state) {
  const from = performance.now();
  const results = [];
  await Promise.all(
    kiosks.map(async (kiosk, i) => {
      // Các máy ngoài đời không bấm cùng một lúc: rải đều trong 3 giây đầu.
      await sleep((SHOW_RESULT_MS * i) / kiosks.length);
      while (!state.stop && performance.now() - from < durationMs) {
        results.push(await scan(url, kiosk, image));
        await sleep(SHOW_RESULT_MS);
      }
    }),
  );
  const minutes = (performance.now() - from) / 60_000;
  const times = results
    .filter((r) => !r.error)
    .map((r) => r.ms)
    .sort((a, b) => a - b);
  const errors = {};
  for (const r of results)
    if (r.error) errors[r.error] = (errors[r.error] ?? 0) + 1;
  return {
    machines: kiosks.length,
    scans: results.length,
    perMinute: Math.round(times.length / minutes),
    failed: results.length - times.length,
    errors,
    p50: percentile(times, 0.5) ?? Infinity,
    p95: percentile(times, 0.95) ?? Infinity,
    max: times.at(-1) ?? Infinity,
  };
}

/** Dữ liệu đo đã có sẵn; k6 chỉ gửi tải và in bảng kết quả. */
async function runK6({ url, kiosks, path, levels, duration, limit, state }) {
  const dir = fs.mkdtempSync(join(os.tmpdir(), 'dotai-'));
  const file = join(dir, 'may.json');
  try {
    fs.writeFileSync(file, JSON.stringify(kiosks), { mode: 0o600 });
    const env = {
      URL: url,
      MAY: file,
      ANH: resolve(path),
      MUC: levels.join(','),
      GIAY: duration / 1000,
      NGUONG: limit / 1000,
    };
    const child = spawn(
      process.env.K6_BIN || 'k6',
      [
        'run',
        '--quiet',
        '--no-usage-report',
        ...Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]),
        join(__dirname, 'may-diem-danh.k6.js'),
      ],
      { stdio: ['ignore', 'inherit', 'pipe'] },
    );
    // Bảng kết quả đã ghi ĐẠT / KHÔNG ĐẠT; bỏ dòng tiếng Anh k6 báo lại điều đó, lỗi khác vẫn hiện.
    child.stderr.on('data', (chunk) => {
      const text = String(chunk);
      if (!/thresholds? on metrics?/.test(text)) process.stderr.write(text);
    });
    state.child = child;
    const code = await new Promise((done, reject) => {
      child.on('exit', done);
      child.on('error', reject);
    }).catch((e) => {
      if (e.code === 'ENOENT')
        fail('Máy này chưa có k6. Cài k6, hoặc đặt K6_BIN=đường dẫn tới k6');
      throw e;
    });
    // 99: có mức không đạt ngưỡng, bảng kết quả đã nói rõ.
    if (code && code !== 99 && !state.stop) fail(`k6 dừng với mã ${code}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function run(db, state) {
  const levels = arg('muc', '1,5,10,20').split(',').map(Number);
  const duration = Number(arg('giay', 45)) * 1000;
  const limit = Number(arg('nguong', 3)) * 1000;
  const url = arg(
    'url',
    `http://127.0.0.1:${process.env.APP_PORT ?? 3000}`,
  ).replace(/\/+$/, '');
  if (!levels.every((n) => Number.isInteger(n) && n > 0 && n <= 40))
    fail('--muc phải là các số từ 1 đến 40, ví dụ 1,5,10,20');
  if (!(duration > 0) || !(limit > 0))
    fail('--giay và --nguong phải là số dương');
  const path = arg('anh');
  if (!path)
    fail(
      'Thiếu --anh: đường dẫn ảnh JPEG rõ mặt của một người đã đăng ký khuôn mặt',
    );
  if (!fs.existsSync(path)) fail(`Không thấy ảnh: ${path}`);
  const image = fs.readFileSync(path);
  if (image[0] !== 0xff || image[1] !== 0xd8) fail('Ảnh phải là JPEG (.jpg)');
  if (image.length > 1024 * 1024)
    fail('Ảnh quá 1 MB. Cắt lấy phần khuôn mặt rồi thử lại');

  const busy = await db.query(
    `SELECT title FROM meetings WHERE deleted_at IS NULL AND status NOT IN ('cancelled', 'completed') AND room_id IS NOT NULL
        AND start_time < now() + interval '30 minutes' AND COALESCE(actual_end_time, end_time) > now()`,
  );
  if (busy.rowCount && !has('van-chay')) {
    fail(
      `Đang có hoặc sắp có ${busy.rowCount} cuộc họp trong 30 phút tới (ví dụ: ${busy.rows[0].title}).\nChờ hết họp rồi đo, hoặc thêm --van-chay nếu chấp nhận camera nhận diện chậm trong lúc đo`,
    );
  }

  const kiosks = await prepare(
    db,
    Math.max(...levels),
    Math.ceil((levels.length * (duration + 40_000)) / 60_000) + 5,
  );
  const first = await scan(url, kiosks[0], image);
  if (first.error)
    fail(
      `Quét thử không được: ${first.error}. BE có đang chạy ở ${url} không?`,
    );
  if (first.outcome !== 'not_invited') {
    fail(
      `Quét thử: máy chủ nhận diện không nhận ra người trong ảnh (${first.outcome}). Dùng ảnh rõ mặt hơn, của người đã đăng ký khuôn mặt`,
    );
  }
  console.log(
    `Ảnh ${Math.round(image.length / 1024)} KB. Mỗi mức ${duration / 1000} giây, chấp nhận khi 95% lượt chờ dưới ${limit / 1000} giây.\n`,
  );
  if (has('k6')) {
    await runK6({ url, kiosks, path, levels, duration, limit, state });
    printLoad();
    return;
  }
  console.log(
    'Số máy | Lượt quét | Lượt/phút | Chờ thường gặp | 95% dưới | Lâu nhất | Lỗi',
  );

  let best = 0;
  let failedLevel = false;
  for (const n of levels) {
    const r = await measure(url, kiosks.slice(0, n), image, duration, state);
    if (state.stop) return;
    const cell = (v, w) => String(v).padStart(w);
    const time = (ms) => (Number.isFinite(ms) ? `${seconds(ms)} s` : '-');
    console.log(
      [
        cell(n, 6),
        cell(r.scans, 9),
        cell(r.perMinute, 9),
        cell(time(r.p50), 14),
        cell(time(r.p95), 8),
        cell(time(r.max), 8),
        r.failed
          ? Object.entries(r.errors)
              .map(([k, v]) => `${k}: ${v}`)
              .join(', ')
          : 0,
      ].join(' | '),
    );
    if (r.p95 <= limit && !r.failed && !failedLevel) best = n;
    else failedLevel = true;
    if (r.p95 > STOP_P95_MS || r.failed > r.scans / 10) {
      console.log(
        'Dừng sớm: chờ quá lâu hoặc lỗi quá nhiều, không tăng thêm máy.',
      );
      break;
    }
    await sleep(3000);
  }
  console.log(
    best
      ? `\nMức cao nhất đạt yêu cầu: ${best} máy cùng quét liên tục.`
      : '\nKhông mức nào đạt yêu cầu.',
  );
  printLoad();
}

function printLoad() {
  const load = os.loadavg()[0];
  if (load)
    console.log(
      `Tải CPU server lúc kết thúc: ${load.toFixed(1)} / ${os.cpus().length} nhân.`,
    );
}

(async () => {
  const env = process.env;
  const db = new Client({
    host: env.DB_HOST,
    port: Number(env.DB_PORT ?? 5432),
    user: env.DB_USERNAME,
    password: env.DB_PASSWORD,
    database: env.DB_DATABASE,
    ssl: env.DB_SSL === 'true' ? { rejectUnauthorized: false } : false,
  });
  await db.connect();
  const state = { stop: false };
  // SIGHUP: mất phiên SSH giữa chừng.
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(signal, () => {
      console.log('\nĐang dừng và dọn dữ liệu đo...');
      state.stop = true;
      state.child?.kill('SIGINT');
    });
  }
  try {
    await cleanUp(db);
    if (!has('don')) await run(db, state);
  } finally {
    await db.query('ROLLBACK').catch(() => {});
    await cleanUp(db);
    const left = await db.query(
      `SELECT (SELECT count(*) FROM meetings WHERE meeting_code LIKE 'DOTAI-%') + (SELECT count(*) FROM rooms WHERE room_code LIKE 'DOTAI-%')
            + (SELECT count(*) FROM attendance_kiosks WHERE name LIKE 'DOTAI-%') AS n`,
    );
    console.log(`Đã dọn dữ liệu đo, còn sót: ${left.rows[0].n}`);
    await db.end();
  }
})().catch((e) => {
  console.error(e.expected ? `\n${e.message}` : e);
  process.exitCode = 1;
});
