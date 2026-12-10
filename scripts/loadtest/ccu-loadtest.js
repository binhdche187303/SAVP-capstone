/**
 * Test tải SAVP bằng k6: giả lập nhiều người dùng đồng thời.
 *
 * Mỗi người dùng ảo (VU) làm 2 việc như trình duyệt thật:
 *   1. Giữ 1 kết nối realtime (Socket.IO qua WebSocket, path /ws).
 *   2. Gọi API định kỳ (mặc định /auth/me và /notifications), nghỉ 5–15 giây giữa các lần.
 *
 * Cách chạy và đọc kết quả: xem scripts/loadtest/README.md
 *
 * Biến môi trường (truyền bằng -e TEN=giatri):
 *   BASE_URL      API gốc            (mặc định http://localhost:3000/api/v1)
 *   WS_URL        Socket.IO endpoint (mặc định ws://localhost:3000/ws/)
 *   ACCOUNTS_FILE file CSV "email,password" (mỗi dòng 1 tài khoản test)
 *   EMAIL/PASSWORD dùng khi chỉ có 1 tài khoản (mọi VU dùng chung)
 *   VUS           số người dùng ảo tối đa (mặc định 100)
 *   RAMP          thời gian tăng dần lên VUS (mặc định 2m)
 *   HOLD          thời gian giữ ở VUS (mặc định 5m)
 *   ENDPOINTS     danh sách GET, cách nhau dấu phẩy (mặc định /auth/me,/notifications?page=1&limit=10)
 *   NO_WS=1       tắt phần WebSocket, chỉ test API
 */
import http from 'k6/http';
import ws from 'k6/ws';
import { check, sleep } from 'k6';
import { Counter, Trend } from 'k6/metrics';
import exec from 'k6/execution';

// Gộp dấu '/' thừa (vd. https://host//api/v1 → server trả 404).
const fixSlashes = (u) => u.replace(/([^:])\/{2,}/g, '$1/');
const BASE_URL = fixSlashes(__ENV.BASE_URL || 'http://localhost:3000/api/v1').replace(/\/$/, '');
const WS_URL = fixSlashes(__ENV.WS_URL || 'ws://localhost:3000/ws/');
const VUS = parseInt(__ENV.VUS || '100', 10);
const RAMP = __ENV.RAMP || '2m';
const HOLD = __ENV.HOLD || '5m';
const NO_WS = __ENV.NO_WS === '1';
const ENDPOINTS = (__ENV.ENDPOINTS || '/auth/me,/notifications?page=1&limit=10')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

// open() chỉ dùng được ở init stage.
const ACCOUNTS = (() => {
  if (__ENV.ACCOUNTS_FILE) {
    return open(__ENV.ACCOUNTS_FILE)
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#') && !/^email\s*,/i.test(l))
      .map((l) => {
        const i = l.indexOf(',');
        return { email: l.slice(0, i).trim(), password: l.slice(i + 1).trim() };
      });
  }
  if (__ENV.EMAIL && __ENV.PASSWORD) {
    return [{ email: __ENV.EMAIL, password: __ENV.PASSWORD }];
  }
  return [];
})();

const wsConnectOk = new Counter('ws_connect_ok');
const wsConnectFail = new Counter('ws_connect_fail');
const loginTime = new Trend('login_duration', true);
const failStatus = new Counter('api_fail');
let loggedFails = 0;

export const options = {
  setupTimeout: '15m',
  scenarios: {
    users: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: RAMP, target: VUS },
        { duration: HOLD, target: VUS },
        { duration: '30s', target: 0 },
      ],
      gracefulRampDown: '30s',
    },
  },
  thresholds: {
    // Ngưỡng "chấp nhận được": dưới 1% lỗi, 95% request trả về dưới 1 giây.
    http_req_failed: ['rate<0.01'],
    'http_req_duration{kind:api}': ['p(95)<1000'],
    // Không phải ngưỡng thật: chỉ để bảng tổng kết tách số lỗi theo mã HTTP (0 = mất kết nối/timeout).
    ...Object.fromEntries(
      ['0', '401', '403', '404', '429', '500', '502', '503', '504'].map((c) => [`api_fail{status:${c}}`, ['count>=0']]),
    ),
  },
};

/** Đăng nhập 1 lần cho mỗi tài khoản, trước khi bắt đầu tăng tải. */
export function setup() {
  if (ACCOUNTS.length === 0) {
    throw new Error('Thiếu tài khoản: đặt ACCOUNTS_FILE=... hoặc EMAIL=... PASSWORD=...');
  }
  const tokens = [];
  for (const acc of ACCOUNTS) {
    const res = http.post(
      `${BASE_URL}/auth/login`,
      JSON.stringify({ email: acc.email, password: acc.password }),
      { headers: { 'Content-Type': 'application/json' }, tags: { kind: 'login' } },
    );
    loginTime.add(res.timings.duration);
    let token = null;
    try {
      const body = res.json();
      token = (body && body.data && body.data.accessToken) || (body && body.accessToken) || null;
    } catch (_) {
      token = null;
    }
    if (res.status === 200 && token) tokens.push(token);
    else console.warn(`Đăng nhập thất bại: ${acc.email} (HTTP ${res.status})`);
  }
  if (tokens.length === 0) throw new Error('Không đăng nhập được tài khoản nào.');
  console.log(`Đã đăng nhập ${tokens.length}/${ACCOUNTS.length} tài khoản. Bắt đầu tăng tải tới ${VUS} VU.`);
  return { tokens };
}

function callApis(token) {
  const params = { headers: { Authorization: `Bearer ${token}` }, tags: { kind: 'api' } };
  for (const path of ENDPOINTS) {
    const res = http.get(`${BASE_URL}${path}`, params);
    const ok = check(res, { 'API trả 2xx': (r) => r.status >= 200 && r.status < 300 });
    if (!ok) {
      failStatus.add(1, { status: String(res.status), endpoint: path });
      // Ghi vài lỗi đầu tiên của mỗi VU để biết ai chặn (backend, Caddy, tường lửa...).
      if (loggedFails < 2) {
        loggedFails++;
        const via = res.headers['Via'] || res.headers['Server'] || '-';
        const body = String(res.body || res.error || '').replace(/\s+/g, ' ').slice(0, 160);
        console.warn(`Lỗi ${res.status} ${path} | via=${via} | retry-after=${res.headers['Retry-After'] || '-'} | ${body}`);
      }
    }
  }
}

/** Socket.IO v4 qua WebSocket thô: "0" open → gửi "40{auth}" → trả lời ping "2" bằng "3". */
function holdSocket(token, seconds) {
  const url = `${WS_URL}${WS_URL.includes('?') ? '&' : '?'}EIO=4&transport=websocket`;
  let connected = false;
  const res = ws.connect(url, {}, (socket) => {
    socket.on('message', (msg) => {
      if (msg.startsWith('0')) {
        socket.send(`40${JSON.stringify({ token })}`);
      } else if (msg.startsWith('40')) {
        connected = true;
        wsConnectOk.add(1); // đếm ngay khi bắt tay xong, không đợi phiên kết thúc
        socket.send('42["user:subscribe"]');
      } else if (msg === '2') {
        socket.send('3');
      }
    });
    // Trong lúc giữ kết nối, gọi API như người đang dùng app.
    socket.setInterval(() => callApis(token), (5 + Math.random() * 10) * 1000);
    socket.setTimeout(() => socket.close(), seconds * 1000);
  });
  if (!(res && res.status === 101 && connected)) wsConnectFail.add(1);
}

export default function (data) {
  const token = data.tokens[(exec.vu.idInTest - 1) % data.tokens.length];
  callApis(token); // mở trang
  if (NO_WS) {
    sleep(5 + Math.random() * 10);
    return;
  }
  // Mỗi "phiên" giữ kết nối 60–120 giây rồi vòng lại (như người dùng chuyển trang/tải lại).
  holdSocket(token, 60 + Math.random() * 60);
}
