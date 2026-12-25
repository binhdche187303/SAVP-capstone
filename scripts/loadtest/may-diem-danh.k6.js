/**
 * Bài k6 đo số máy điểm danh quét cùng lúc. KHÔNG chạy trực tiếp: chạy qua script tạo dữ liệu đo
 *   node scripts/loadtest/do-tai-may-diem-danh.cjs --k6 --anh ~/mat.jpg
 *
 * Mỗi VU là một máy, làm y như trang máy điểm danh: 15 giây hỏi lịch phòng một lần, gửi ảnh, chờ kết quả,
 * hiện kết quả 3 giây rồi quét người kế tiếp.
 */
import http from 'k6/http';
import { sleep } from 'k6';
import exec from 'k6/execution';
import { Counter, Rate, Trend } from 'k6/metrics';

const URL = `${__ENV.URL}/api/v1/attendance-kiosk`;
const LEVELS = __ENV.MUC.split(',').map(Number);
const SECONDS = Number(__ENV.GIAY);
const LIMIT_MS = Number(__ENV.NGUONG) * 1000;
const KIOSKS = JSON.parse(open(__ENV.MAY));
const IMAGE = open(__ENV.ANH, 'b');

const SHOW_RESULT_S = 3;
const STATE_EVERY_MS = 15000;
/** Trang máy điểm danh cũng tự hủy sau 15 giây. */
const TIMEOUT_S = 15;
const STOP_P95_MS = 8000;
const ERRORS = ['quá 15 giây', 'mất kết nối', 'KIOSK_RECOGNITION_DOWN', 'KIOSK_BUSY', 'không nhận ra mặt', 'khác'];

const waitTime = new Trend('cho_quet', true);
const stateTime = new Trend('hoi_lich', true);
const failed = new Rate('quet_loi');
const errors = new Counter('ma_loi');

export const options = {
  summaryTrendStats: ['count', 'med', 'p(95)', 'max'],
  scenarios: Object.fromEntries(
    LEVELS.map((n, i) => [
      `may_${n}`,
      {
        executor: 'per-vu-iterations',
        vus: n,
        iterations: 1,
        startTime: `${i * (SECONDS + TIMEOUT_S + SHOW_RESULT_S)}s`,
        maxDuration: `${SECONDS + TIMEOUT_S + SHOW_RESULT_S}s`,
        gracefulStop: '0s',
        env: { SO_MAY: String(n) },
        tags: { muc: String(n) },
      },
    ]),
  ),
  // Khai báo ngưỡng theo từng mức thì k6 mới tách số liệu theo mức; chờ quá lâu thì tự dừng để không ép server.
  thresholds: Object.assign(
    {},
    ...LEVELS.map((n) => ({
      [`cho_quet{muc:${n}}`]: [
        `p(95)<${LIMIT_MS}`,
        { threshold: `p(95)<${STOP_P95_MS}`, abortOnFail: true, delayAbortEval: '15s' },
      ],
      [`quet_loi{muc:${n}}`]: ['rate==0', { threshold: 'rate<0.1', abortOnFail: true, delayAbortEval: '15s' }],
      [`hoi_lich{muc:${n}}`]: ['p(95)<2000'],
    })),
    ...ERRORS.map((e) => ({ [`ma_loi{ma:${e}}`]: ['count>=0'] })),
  ),
};

const errorOf = (res) => {
  if (res.error_code === 1050) return 'quá 15 giây';
  if (!res.status) return 'mất kết nối';
  let body = null;
  try {
    body = res.json();
  } catch (_) {
    // Caddy trả trang lỗi HTML.
  }
  if (res.status === 200) return body?.data?.outcome === 'not_invited' ? null : 'không nhận ra mặt';
  const code = body?.error?.code;
  return ERRORS.includes(code) ? code : 'khác';
};

export default function () {
  const machines = Number(__ENV.SO_MAY);
  const index = exec.scenario.iterationInTest;
  const kiosk = KIOSKS[index];
  const params = { headers: { Authorization: `Bearer ${kiosk.code}.${kiosk.device}` }, timeout: `${TIMEOUT_S}s` };
  const end = Date.now() + SECONDS * 1000;
  // Các máy ngoài đời không bấm cùng một lúc: rải đều trong 3 giây đầu.
  sleep((SHOW_RESULT_S * index) / machines);
  let askedAt = 0;
  while (Date.now() < end) {
    if (Date.now() - askedAt >= STATE_EVERY_MS) {
      askedAt = Date.now();
      stateTime.add(http.get(`${URL}/state`, params).timings.duration);
    }
    const res = http.post(`${URL}/scan`, { image: http.file(IMAGE, 'kiosk.jpg', 'image/jpeg') }, params);
    const error = errorOf(res);
    // Tính cả lượt lỗi: người đứng trước máy vẫn phải chờ chừng đó.
    waitTime.add(res.timings.duration);
    failed.add(Boolean(error));
    if (error) errors.add(1, { ma: error });
    sleep(SHOW_RESULT_S);
  }
}

export function handleSummary({ metrics }) {
  const values = (name) => metrics[name]?.values ?? {};
  const s = (ms) => `${(ms / 1000).toFixed(2)} s`;
  const cell = (v, w) => String(v).padStart(w);
  const lines = ['', 'Số máy | Lượt quét | Lượt/phút | Chờ thường gặp | 95% dưới | Lâu nhất | Lượt lỗi | Hỏi lịch (95%) | Kết quả'];
  let best = 0;
  let broken = false;
  for (const n of LEVELS) {
    const wait = values(`cho_quet{muc:${n}}`);
    if (!wait.count) {
      lines.push(`${cell(n, 6)} | chưa đo (đã dừng sớm ở mức trước)`);
      broken = true;
      continue;
    }
    const lost = values(`quet_loi{muc:${n}}`).passes ?? 0;
    const ok = wait['p(95)'] < LIMIT_MS && lost === 0;
    if (ok && !broken) best = n;
    if (!ok) broken = true;
    lines.push(
      [
        cell(n, 6),
        cell(wait.count, 9),
        cell(Math.round((wait.count - lost) / (SECONDS / 60)), 9),
        cell(s(wait.med), 14),
        cell(s(wait['p(95)']), 8),
        cell(s(wait.max), 8),
        cell(lost, 8),
        cell(s(values(`hoi_lich{muc:${n}}`)['p(95)'] ?? 0), 14),
        ok ? 'ĐẠT' : 'KHÔNG ĐẠT',
      ].join(' | '),
    );
  }
  const seen = ERRORS.map((e) => [e, values(`ma_loi{ma:${e}}`).count ?? 0]).filter(([, count]) => count);
  if (seen.length) lines.push('', `Lỗi gặp phải: ${seen.map(([e, count]) => `${e} ${count} lượt`).join(', ')}`);
  lines.push('', best ? `Mức cao nhất đạt yêu cầu: ${best} máy cùng quét liên tục.` : 'Không mức nào đạt yêu cầu.', '');
  return { stdout: lines.join('\n') };
}
