-- Trả chiều camera cổng và các lượt đã ghi về trước lần chạy đầu tiên của sua.sql.
\set ON_ERROR_STOP on
SET statement_timeout = 0;
BEGIN;
LOCK TABLE gate_access_logs IN SHARE ROW EXCLUSIVE MODE;
UPDATE system_configs SET config_json = (SELECT config_json FROM chieu_cong_truoc_cau_hinh), updated_at = now()
 WHERE config_key = 'ivss.channel_direction_map' AND is_active;
UPDATE iot_device_events e
   SET payload_json = (e.payload_json - 'direction' - 'gateDirection')
       || jsonb_strip_nulls(jsonb_build_object('direction', t.direction, 'gateDirection', t.gate_direction))
  FROM chieu_cong_truoc_su_kien t WHERE t.id = e.id;
-- Bỏ ghép trước rồi mới trả lại, vì hai lượt không được cùng trỏ tới một lượt.
UPDATE gate_access_logs l SET paired_log_id = NULL, duration_seconds = NULL
 WHERE id IN (SELECT id FROM chieu_cong_truoc_luot) OR paired_log_id IN (SELECT id FROM chieu_cong_truoc_luot);
UPDATE gate_access_logs l SET direction = t.direction, paired_log_id = x.id, duration_seconds = CASE WHEN x.id IS NOT NULL THEN t.duration_seconds END
  FROM chieu_cong_truoc_luot t LEFT JOIN gate_access_logs x ON x.id = t.paired_log_id WHERE t.id = l.id;
DROP TABLE chieu_cong_truoc_cau_hinh, chieu_cong_truoc_su_kien, chieu_cong_truoc_luot;
COMMIT;
\echo 'Đã trả về như cũ. Số liệu xe theo giờ trên bảng điều khiển của các ngày đã qua cần tính lại riêng.'
