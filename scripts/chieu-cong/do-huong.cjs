// Đo thử: quỹ đạo trên HGVision có cho biết xe đang LẠI GẦN hay ĐI XA camera cổng không.
// Chỉ đọc HGVision (lịch sử + quỹ đạo), không đọc/ghi CSDL, không in biển số hay khóa kết nối.
// Chạy trong thư mục BE: node scripts/chieu-cong/do-huong.cjs   (GIO=12 giờ gần nhất, MAU=36 xe mỗi camera)
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env'), quiet: true });

const CAMERAS = ['Gate1-1', 'Gate1-2', 'Gate1-3', 'Gate2-1', 'Gate2-2', 'Gate2-3', 'Gate2-4', 'Gate2A-1', 'Gate2A-2', 'Gate2A-3', 'Gate3-1', 'Gate3-2'];
const HOURS = Number(process.env.GIO) || 12;
const SAMPLES = Number(process.env.MAU) || 36;
const SLICES = 6;
const MIN_RATIO = 1.15; // khung xe phải to lên / nhỏ đi ít nhất 15%
const base = String(process.env.HGVISION_BASE_URL || '').replace(/\/+$/, '');

const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];

/** 'gan' | 'xa' | 'khong-ro' | 'thieu' từ các điểm quỹ đạo, so 1/3 đầu với 1/3 cuối. */
function classify(points) {
  const p = (Array.isArray(points) ? points : [])
    .map((q) => ({ t: Number(q.timestamp), y: Number(q.y), s: Math.sqrt(Number(q.w) * Number(q.h)) }))
    .filter((q) => Number.isFinite(q.t) && Number.isFinite(q.y) && q.s > 0)
    .sort((a, b) => a.t - b.t);
  if (p.length < 4) return 'thieu';
  const n = Math.max(1, Math.floor(p.length / 3));
  const head = p.slice(0, n);
  const tail = p.slice(-n);
  const s0 = median(head.map((q) => q.s));
  const s1 = median(tail.map((q) => q.s));
  const move = (median(tail.map((q) => q.y)) - median(head.map((q) => q.y))) / Math.max(s0, s1);
  const bySize = s1 / s0 >= MIN_RATIO ? 1 : s0 / s1 >= MIN_RATIO ? -1 : 0;
  const byMove = move >= 0.25 ? 1 : move <= -0.25 ? -1 : 0;
  const sum = bySize + byMove;
  return sum > 0 ? 'gan' : sum < 0 ? 'xa' : 'khong-ro';
}

let token = '';
async function call(url, init = {}) {
  const res = await fetch(base + url, {
    ...init,
    headers: { ...(token && { Authorization: `Bearer ${token}` }), ...init.headers },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

const hhmmss = (sec) => new Date(sec * 1000).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour12: false });

async function sample(cam, from, to, take) {
  const q = new URLSearchParams({ camera_id: cam, start_time: String(from), end_time: String(to), page: '1', page_size: '100' });
  const rows = ((await call(`/api/history?${q}`)).data || []).filter((o) => o.lp_text && String(o.lp_text).trim() && o.object_id);
  const step = Math.max(1, rows.length / take);
  return Array.from({ length: Math.min(take, rows.length) }, (_, i) => rows[Math.floor(i * step)]);
}

async function measure(cam, objects, errors) {
  const out = [];
  const queue = [...objects];
  const worker = async () => {
    for (let o = queue.shift(); o; o = queue.shift()) await one(o);
  };
  const one = async (o) => {
    try {
      const t = await call(`/api/counting-objects/${encodeURIComponent(o.object_id)}/trajectory?${new URLSearchParams({ camera_name: cam })}`);
      out.push({ at: o.first_timestamp || o.last_timestamp, moto: /moto/i.test(o.object_type || ''), kind: classify(t.points) });
    } catch (e) {
      errors.set(e.message, (errors.get(e.message) || 0) + 1);
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  return out;
}

async function main() {
  if (!base) throw new Error('Thiếu HGVISION_BASE_URL trong .env');
  token = (await call('/api/oauth/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ grant_type: 'client_credentials', client_id: process.env.HGVISION_CLIENT_ID, client_secret: process.env.HGVISION_CLIENT_SECRET }),
  })).access_token;

  const now = Math.floor(Date.now() / 1000);
  const slice = (HOURS * 3600) / SLICES;
  const errors = new Map();
  const table = {};
  const examples = [];
  for (const cam of CAMERAS) {
    const objects = [];
    for (let i = 0; i < SLICES; i++) {
      const from = Math.floor(now - (i + 1) * slice);
      objects.push(...(await sample(cam, from, Math.floor(from + slice), Math.ceil(SAMPLES / SLICES))));
    }
    const got = await measure(cam, objects, errors);
    const count = (kind, moto) => got.filter((g) => g.kind === kind && (moto === undefined || g.moto === moto)).length;
    table[cam] = {
      'Số xe': objects.length,
      'Lại gần': count('gan'), 'Đi xa': count('xa'), 'Không rõ': count('khong-ro'), 'Thiếu quỹ đạo': objects.length - got.length + count('thieu'),
      'Xe máy gần/xa': `${count('gan', true)}/${count('xa', true)}`,
      'Ô tô gần/xa': `${count('gan', false)}/${count('xa', false)}`,
    };
    for (const [kind, label] of [['gan', 'lại gần'], ['xa', 'đi xa']]) {
      got.filter((g) => g.kind === kind).slice(0, 2).forEach((g) => examples.push(`${cam}  ${hhmmss(g.at)}  ${g.moto ? 'xe máy' : 'ô tô'}  ${label}`));
    }
  }
  console.log(`Trong ${HOURS} giờ gần nhất:`);
  console.table(table);
  if (errors.size) console.log('Lỗi khi đọc quỹ đạo:', Object.fromEntries(errors));

  console.log('\nQuỹ đạo cũ còn giữ không (Gate3-1, 5 xe mỗi mốc):');
  for (const days of [1, 3, 7, 14, 30]) {
    try {
      const at = now - days * 86400;
      const got = await measure('Gate3-1', await sample('Gate3-1', at - 7200, at + 7200, 5), new Map());
      console.log(`  ${days} ngày trước: ${got.filter((g) => g.kind !== 'thieu').length} xe có quỹ đạo`);
    } catch (e) {
      console.log(`  ${days} ngày trước: lỗi ${e.message}`);
    }
  }
  console.log('\nVí dụ để đối chiếu với clip:');
  examples.forEach((e) => console.log(`  ${e}`));
}

if (require.main === module) {
  main().catch((e) => { console.error('Không đo được:', e.message); process.exit(1); });
}
module.exports = { classify };
