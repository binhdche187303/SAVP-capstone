// Điền hướng đi (lại gần / đi xa camera) cho các lượt Ô TÔ cũ ở cổng, đọc từ quỹ đạo HGVision.
// Chỉ thêm payload.heading + hgObjectId, chưa đổi chiều vào/ra: chạy xong thì chạy sua.sql để tính lại.
// Xe máy chỉ có biển sau nên chiều theo hướng nhìn của camera đã đúng, không cần xét.
// Không còn quỹ đạo thì để yên, trừ làn ô tô gần như chỉ đi một chiều (Gate2-1, Gate2-4): lấy theo đa số.
// Chạy trong thư mục BE, sau npm run build: node scripts/chieu-cong/huong-xe-cu.cjs   (NGAY=14)
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
require('dotenv').config({ path: path.join(ROOT, '.env'), quiet: true });
const { Client } = require('pg');
const { HgvisionClient } = require(path.join(ROOT, 'dist/modules/hgvision/hgvision.client.js'));
const { headingFromTrajectory, usualCarHeading } = require(path.join(ROOT, 'dist/modules/anpr/utils/vehicle-heading.js'));
const { normalizePlate } = require(path.join(ROOT, 'dist/modules/anpr/utils/normalize-plate.js'));

const DAYS = Number(process.env.NGAY) || 14;
const WINDOW = 3600; // mỗi lần đọc lịch sử một giờ
const MAX_GAP = 90; // lượt gộp giữ giờ của lần đọc cuối, lệch tối đa 90 giây

const hg = new HgvisionClient({
  baseUrl: process.env.HGVISION_BASE_URL,
  clientId: process.env.HGVISION_CLIENT_ID,
  clientSecret: process.env.HGVISION_CLIENT_SECRET,
  timeoutMs: 15000,
});

async function pool(items, size, run) {
  const queue = [...items];
  await Promise.all(Array.from({ length: size }, async () => {
    for (let x = queue.shift(); x !== undefined; x = queue.shift()) await run(x);
  }));
}

async function historyOf(camera, from) {
  const out = [];
  for (let page = 1; page <= 20; page++) {
    const r = await hg.searchHistory({ startTime: from - MAX_GAP, endTime: from + WINDOW, cameraIds: [camera], page, pageSize: 100 });
    out.push(...(r.data ?? []));
    if (!r.data?.length || page * (r.page_size || 100) >= (r.total ?? 0)) break;
  }
  return out.filter((o) => o.lp_text && o.object_id);
}

async function main() {
  const db = new Client({
    host: process.env.DB_HOST, port: Number(process.env.DB_PORT) || 5432, user: process.env.DB_USERNAME,
    password: process.env.DB_PASSWORD, database: process.env.DB_DATABASE,
  });
  await db.connect();
  try {
    const { rows } = await db.query(
      `SELECT e.id, extract(epoch FROM e.event_time)::float8 AS at, e.payload_json->>'plateNumber' AS plate, c.key AS camera
         FROM system_configs s CROSS JOIN LATERAL jsonb_each_text(s.config_json) c
         JOIN system_configs z ON z.config_key = 'ivss.channel_zone_map' AND z.is_active AND z.config_json ? c.value
         JOIN iot_device_events e ON e.payload_json->>'channelId' = c.value
        WHERE s.config_key = 'hgvision.camera_channel_map' AND s.is_active
          AND e.event_type = 'ivss_vehicle_event' AND e.event_time > now() - $1 * interval '1 day'
          AND e.payload_json->>'heading' IS NULL
          AND coalesce(e.payload_json->>'vehicleType', '') !~* 'moto|bicycle'`, [DAYS]);
    console.log(`${rows.length} lượt ô tô cần xét trong ${DAYS} ngày.`);

    const groups = new Map();
    for (const r of rows) {
      const from = Math.floor(r.at / WINDOW) * WINDOW;
      const key = `${r.camera}|${from}`;
      if (!groups.has(key)) groups.set(key, { camera: r.camera, from, rows: [] });
      groups.get(key).rows.push(r);
    }
    const stat = {};
    const found = [];
    let failed = 0;
    await pool(groups.values(), 4, async (g) => {
      const s = (stat[g.camera] ??= { 'Lại gần': 0, 'Đi xa': 0, 'Theo đa số': 0, 'Không rõ': 0 });
      let objects = [];
      try { objects = await historyOf(g.camera, g.from); } catch { failed++; s['Không rõ'] += g.rows.length; return; }
      for (const r of g.rows) {
        const best = objects
          .filter((o) => normalizePlate(o.lp_text) === r.plate)
          .map((o) => ({ id: o.object_id, gap: Math.abs((o.first_timestamp ?? o.last_timestamp ?? 0) - r.at) }))
          .sort((a, b) => a.gap - b.gap)[0];
        const heading = best && best.gap <= MAX_GAP
          ? await hg.getObjectTrajectory(best.id).then((t) => headingFromTrajectory(t?.points)).catch(() => null)
          : null;
        const usual = heading ? null : usualCarHeading(g.camera);
        s[heading === 'toward' ? 'Lại gần' : heading === 'away' ? 'Đi xa' : usual ? 'Theo đa số' : 'Không rõ']++;
        if (heading || usual) found.push({ id: r.id, heading: heading || usual, object: best?.id, usual: usual ? true : undefined });
      }
    });
    console.table(stat);
    if (failed) console.log(`${failed} khung giờ không đọc được lịch sử HGVision; chạy lại lệnh này để thử tiếp.`);

    const done = await db.query(
      `UPDATE iot_device_events e
          SET payload_json = e.payload_json || jsonb_strip_nulls(jsonb_build_object('heading', x.heading, 'hgObjectId', x.object, 'headingUsual', x.usual))
         FROM jsonb_to_recordset($1::jsonb) AS x(id uuid, heading text, object text, usual boolean)
        WHERE e.id = x.id AND e.payload_json->>'heading' IS NULL`, [JSON.stringify(found)]);
    console.log(`Đã điền hướng cho ${done.rowCount} lượt. Tiếp theo chạy sua.sql để tính lại chiều vào/ra.`);
  } finally {
    await db.end();
  }
}
main().catch((e) => { console.error('Chưa làm được:', e.message); process.exit(1); });
