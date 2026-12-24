-- Đặt lại chiều vào/ra của camera cổng, rồi sửa các lượt đã ghi sai và ghép lại cặp vào - ra.
-- Thêm camera hoặc đổi chiều: sửa danh sách ở bảng "muon" rồi chạy lại; chạy nhiều lần vẫn ra cùng kết quả.
-- Bảng "muon" là hướng camera nhìn: leave = ra ngoài trường, enter = vào trong. Xe đi xa camera đi theo
-- hướng đó; xe đã biết là lại gần (payload.heading = 'toward') thì ngược lại; 'unknown' thì để yên.
-- Hoàn tác: hoan-tac.sql (trả về trạng thái trước lần chạy đầu tiên).
\set ON_ERROR_STOP on
\timing off
SET client_min_messages = warning;
SET statement_timeout = 0;

CREATE TEMP TABLE muon(cam text PRIMARY KEY, chieu text NOT NULL, kenh text);
INSERT INTO muon(cam, chieu) VALUES
  ('Gate1-3', 'leave'),
  ('Gate2-1', 'leave'), ('Gate2-2', 'leave'), ('Gate2-3', 'enter'), ('Gate2-4', 'enter'),
  ('Gate2A-1', 'enter'), ('Gate2A-2', 'leave'), ('Gate2A-3', 'leave'),
  ('Gate3-1', 'leave'), ('Gate3-2', 'enter');
UPDATE muon SET kenh = (
  SELECT min(e.value) FROM system_configs s, jsonb_each_text(s.config_json) e
   WHERE s.config_key = 'hgvision.camera_channel_map' AND s.is_active AND lower(trim(e.key)) = lower(muon.cam)
  HAVING count(DISTINCT e.value) = 1);
DO $$
DECLARE thieu text;
BEGIN
  SELECT string_agg(cam, ', ') INTO thieu FROM muon WHERE kenh IS NULL;
  IF thieu IS NOT NULL THEN RAISE EXCEPTION 'Không tìm thấy đúng một kênh cho: %. Chưa thay đổi gì.', thieu; END IF;
END $$;

CREATE FUNCTION pg_temp.chieu_xe(nhin text, huong text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN huong IS DISTINCT FROM 'toward' THEN nhin WHEN nhin = 'enter' THEN 'leave' ELSE 'enter' END $$;

\echo '1/4. Chiều đang đặt và chiều đúng'
SELECT m.cam AS "Camera", m.kenh AS "Kênh",
       CASE s.config_json->>m.kenh WHEN 'enter' THEN 'vào' WHEN 'leave' THEN 'ra' ELSE coalesce(s.config_json->>m.kenh, '-') END AS "Đang đặt",
       CASE m.chieu WHEN 'enter' THEN 'vào' ELSE 'ra' END AS "Đúng",
       CASE WHEN s.config_json->>m.kenh IS DISTINCT FROM m.chieu THEN 'SỬA' ELSE '' END AS " "
  FROM muon m, system_configs s WHERE s.config_key = 'ivss.channel_direction_map' AND s.is_active ORDER BY 1;

BEGIN;
CREATE TABLE IF NOT EXISTS chieu_cong_truoc_cau_hinh AS
  SELECT config_json FROM system_configs WHERE config_key = 'ivss.channel_direction_map' AND is_active;
UPDATE system_configs
   SET config_json = config_json || (SELECT jsonb_object_agg(kenh, chieu) FROM muon), updated_at = now()
 WHERE config_key = 'ivss.channel_direction_map' AND is_active;
COMMIT;

\echo '2/4. Chờ 40 giây để hệ thống đọc cấu hình mới...'
SELECT pg_sleep(40) \g /dev/null

\echo '3/4. Sửa các sự kiện camera đã ghi'
BEGIN;
CREATE TABLE IF NOT EXISTS chieu_cong_truoc_su_kien(id uuid PRIMARY KEY, direction text, gate_direction text);
CREATE TEMP TABLE sk ON COMMIT PRESERVE ROWS AS
  SELECT e.id, e.event_type, e.event_time, pg_temp.chieu_xe(m.chieu, e.payload_json->>'heading') AS chieu
    FROM iot_device_events e
    JOIN muon m ON CASE WHEN nullif(trim(e.payload_json->>'cameraName'), '') IS NOT NULL
                        THEN lower(trim(e.payload_json->>'cameraName')) = lower(m.cam)
                        ELSE e.payload_json->>'channelId' = m.kenh END
   WHERE (e.event_type = 'ivss_vehicle_event' AND e.payload_json->>'heading' IS DISTINCT FROM 'unknown'
          AND e.payload_json->>'gateDirection' IS DISTINCT FROM pg_temp.chieu_xe(m.chieu, e.payload_json->>'heading'))
      OR (e.event_type = 'ivss_face_event' AND e.payload_json->>'direction' IS DISTINCT FROM m.chieu);
INSERT INTO chieu_cong_truoc_su_kien
  SELECT e.id, e.payload_json->>'direction', e.payload_json->>'gateDirection' FROM iot_device_events e JOIN sk USING (id)
  ON CONFLICT DO NOTHING;
UPDATE iot_device_events e
   SET payload_json = jsonb_set(e.payload_json,
         CASE WHEN sk.event_type = 'ivss_vehicle_event' THEN '{gateDirection}' ELSE '{direction}' END::text[], to_jsonb(sk.chieu))
  FROM sk WHERE sk.id = e.id;
COMMIT;

\echo '4/4. Sửa lượt qua cổng, ghép lại cặp vào - ra, tính lại số liệu theo giờ'
BEGIN;
LOCK TABLE gate_access_logs IN SHARE ROW EXCLUSIVE MODE;
CREATE TABLE IF NOT EXISTS chieu_cong_truoc_luot(id uuid PRIMARY KEY, direction text, paired_log_id uuid, duration_seconds int);
CREATE TEMP TABLE doi AS
  SELECT l.id, l.user_id, l.zone_id, l.plate_number, l.access_time, pg_temp.chieu_xe(m.chieu, e.payload_json->>'heading') AS chieu
    FROM gate_access_logs l
    LEFT JOIN iot_device_events e ON e.id = l.event_id
    JOIN muon m ON CASE WHEN nullif(trim(e.payload_json->>'cameraName'), '') IS NOT NULL
                        THEN lower(trim(e.payload_json->>'cameraName')) = lower(m.cam)
                        ELSE coalesce(e.payload_json->>'channelId', l.metadata_json->>'channelId') = m.kenh END
   WHERE l.direction <> pg_temp.chieu_xe(m.chieu, e.payload_json->>'heading');
-- Cùng biển, cùng cổng, cùng giây đã có lượt chiều kia: giữ nguyên, vì hệ thống không cho hai lượt trùng nhau.
CREATE TEMP TABLE bo_qua AS
  SELECT d.id FROM doi d JOIN gate_access_logs x
    ON x.zone_id = d.zone_id AND x.plate_number = d.plate_number AND x.access_time = d.access_time AND x.direction = d.chieu;
DELETE FROM doi WHERE id IN (SELECT id FROM bo_qua);
CREATE TEMP TABLE nguoi AS SELECT DISTINCT user_id FROM doi WHERE user_id IS NOT NULL;
CREATE TEMP TABLE dung AS
  SELECT id FROM doi
  UNION SELECT l.id FROM gate_access_logs l JOIN nguoi USING (user_id)
  UNION SELECT l.id FROM gate_access_logs l JOIN doi ON l.paired_log_id = doi.id;
INSERT INTO chieu_cong_truoc_luot
  SELECT l.id, l.direction, l.paired_log_id, l.duration_seconds FROM gate_access_logs l JOIN dung USING (id)
  ON CONFLICT DO NOTHING;
UPDATE gate_access_logs l SET paired_log_id = NULL, duration_seconds = NULL
  FROM dung WHERE dung.id = l.id AND (l.paired_log_id IS NOT NULL OR l.duration_seconds IS NOT NULL);
UPDATE gate_access_logs l SET direction = doi.chieu FROM doi WHERE doi.id = l.id;
-- Cùng quy tắc với chương trình: mỗi lượt ra ghép với lượt vào gần nhất trước đó của người ấy, trong 24 giờ.
DO $$
DECLARE r record; v record; giay int;
BEGIN
  FOR r IN SELECT l.id, l.user_id, l.access_time FROM gate_access_logs l JOIN nguoi USING (user_id)
            WHERE l.direction = 'leave' ORDER BY l.access_time, l.id LOOP
    SELECT id, access_time INTO v FROM gate_access_logs
     WHERE user_id = r.user_id AND direction = 'enter' AND paired_log_id IS NULL
       AND access_time < r.access_time AND access_time >= r.access_time - interval '24 hours'
     ORDER BY access_time DESC LIMIT 1;
    CONTINUE WHEN NOT FOUND;
    giay := floor(extract(epoch FROM r.access_time - v.access_time));
    UPDATE gate_access_logs SET paired_log_id = v.id, duration_seconds = giay WHERE id = r.id;
    UPDATE gate_access_logs SET paired_log_id = r.id, duration_seconds = giay WHERE id = v.id;
  END LOOP;
END $$;
-- Số liệu xe theo giờ: chỉ tính lại giờ nào còn đủ sự kiện gốc.
LOCK TABLE kpi_vehicle_hourly IN SHARE ROW EXCLUSIVE MODE;
CREATE TEMP TABLE xe AS
  SELECT date_trunc('hour', event_time, 'UTC') AS gio, zone_id, payload_json->>'vehicleType' AS loai,
         COALESCE(payload_json->>'gateDirection', payload_json->>'direction') AS chieu,
         payload_json->>'matchState' AS khop, count(*) AS so
    FROM iot_device_events
   WHERE event_type = 'ivss_vehicle_event'
     AND event_time >= (SELECT date_trunc('hour', min(event_time), 'UTC') FROM sk WHERE event_type = 'ivss_vehicle_event')
   GROUP BY 1, 2, 3, 4, 5;
CREATE TEMP TABLE gio AS
  SELECT gio FROM (SELECT gio, sum(so) AS so FROM xe GROUP BY 1) a
  JOIN (SELECT bucket_hour AS gio, sum(event_count) AS so FROM kpi_vehicle_hourly GROUP BY 1) b USING (gio, so)
  WHERE gio IN (SELECT date_trunc('hour', event_time, 'UTC') FROM sk WHERE event_type = 'ivss_vehicle_event');
DELETE FROM kpi_vehicle_hourly WHERE bucket_hour IN (SELECT gio FROM gio);
INSERT INTO kpi_vehicle_hourly (bucket_hour, zone_id, vehicle_type, direction, match_state, event_count)
  SELECT gio, zone_id, loai, chieu, khop, so FROM xe WHERE gio IN (SELECT gio FROM gio);
COMMIT;

SELECT (SELECT count(*) FROM sk) AS "Sự kiện đã sửa", (SELECT count(*) FROM doi) AS "Lượt qua cổng đã sửa",
       (SELECT count(*) FROM nguoi) AS "Số người được ghép lại", (SELECT count(*) FROM bo_qua) AS "Lượt trùng giữ nguyên",
       (SELECT count(*) FROM gio) AS "Số giờ tính lại";

\echo 'Kiểm tra: 14 ngày gần đây, lượt đầu ngày phải chủ yếu ở camera VÀO, lượt cuối ngày ở camera RA'
WITH g AS (
  SELECT coalesce(e.payload_json->>'channelId', l.metadata_json->>'channelId') AS kenh, l.direction,
         row_number() OVER (PARTITION BY l.user_id, ngay ORDER BY l.access_time) AS tt,
         row_number() OVER (PARTITION BY l.user_id, ngay ORDER BY l.access_time DESC) AS tc
    FROM gate_access_logs l CROSS JOIN LATERAL (SELECT (l.access_time AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS ngay) n
    LEFT JOIN iot_device_events e ON e.id = l.event_id
   WHERE l.access_time > now() - interval '14 days' AND l.user_id IS NOT NULL)
SELECT c.key AS "Camera", CASE d.config_json->>c.value WHEN 'enter' THEN 'vào' WHEN 'leave' THEN 'ra' ELSE '-' END AS "Đang đặt",
       count(*) FILTER (WHERE g.direction = 'enter') AS "Lượt vào", count(*) FILTER (WHERE g.direction = 'leave') AS "Lượt ra",
       count(*) FILTER (WHERE tt = 1) AS "Đầu ngày", count(*) FILTER (WHERE tc = 1) AS "Cuối ngày"
  FROM system_configs s CROSS JOIN LATERAL jsonb_each_text(s.config_json) c
  JOIN system_configs d ON d.config_key = 'ivss.channel_direction_map' AND d.is_active
  LEFT JOIN g ON g.kenh = c.value
 WHERE s.config_key = 'hgvision.camera_channel_map' AND s.is_active AND c.key ILIKE 'gate%'
 GROUP BY 1, 2 ORDER BY 1;
