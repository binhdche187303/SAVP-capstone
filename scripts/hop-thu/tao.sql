-- Tạo một cuộc họp thử để kiểm tra trang live và máy điểm danh. Xóa bằng xoa.sql sau khi thử xong.
-- psql ... -v phong='Phòng họp A107' -v nguoi='14.229,14.230' -v batdau=0 -v dai=60 -f scripts/hop-thu/tao.sql
--   phong: tên phòng đúng như trên web. nguoi: mã cán bộ được mời, người đầu tiên là chủ trì.
--   batdau: số phút tính từ bây giờ (âm = đã bắt đầu). dai: số phút họp.
\set ON_ERROR_STOP on
\if :{?phong} \else \echo 'Thiếu -v phong=...' \quit \endif
\if :{?nguoi} \else \echo 'Thiếu -v nguoi=...' \quit \endif
\if :{?batdau} \else \set batdau 0 \endif
\if :{?dai} \else \set dai 60 \endif
BEGIN;
SELECT set_config('hopthu.phong', :'phong', true), set_config('hopthu.nguoi', :'nguoi', true),
       set_config('hopthu.batdau', :'batdau', true), set_config('hopthu.dai', :'dai', true) \g /dev/null
DO $$
DECLARE
  v_room uuid; v_rooms int; v_host uuid; v_id uuid := gen_random_uuid(); v_missing text; v_busy text;
  v_codes text[] := string_to_array(replace(current_setting('hopthu.nguoi'), ' ', ''), ',');
  v_from timestamptz := date_trunc('minute', now()) + make_interval(mins => current_setting('hopthu.batdau')::int);
  v_to timestamptz := v_from + make_interval(mins => current_setting('hopthu.dai')::int);
BEGIN
  SELECT count(*), min(id::text)::uuid INTO v_rooms, v_room FROM rooms
   WHERE lower(trim(room_name)) = lower(trim(current_setting('hopthu.phong'))) AND deleted_at IS NULL AND is_active;
  IF v_rooms <> 1 THEN RAISE EXCEPTION 'Có % phòng tên "%". Chép đúng tên phòng trên web', v_rooms, current_setting('hopthu.phong'); END IF;
  SELECT string_agg(c, ', ') INTO v_missing FROM unnest(v_codes) c
   WHERE NOT EXISTS (SELECT 1 FROM users WHERE employee_code = c AND deleted_at IS NULL);
  IF v_missing IS NOT NULL THEN RAISE EXCEPTION 'Không có tài khoản mang mã: %', v_missing; END IF;
  SELECT string_agg(title, '; ') INTO v_busy FROM meetings
   WHERE room_id = v_room AND deleted_at IS NULL AND status <> 'cancelled' AND meeting_code NOT LIKE 'HOPTHU-%'
     AND start_time < v_to + interval '30 minutes' AND COALESCE(actual_end_time, end_time) > v_from - interval '30 minutes';
  IF v_busy IS NOT NULL THEN RAISE EXCEPTION 'Phòng đang có họp thật trong khung giờ này: %. Chọn phòng hoặc giờ khác', v_busy; END IF;
  SELECT id INTO v_host FROM users WHERE employee_code = v_codes[1] AND deleted_at IS NULL;
  INSERT INTO meetings (id, meeting_code, title, organizer_id, host_id, room_id, status, start_time, end_time)
  VALUES (v_id, 'HOPTHU-' || left(v_id::text, 8), '[THỬ] Họp thử ' || to_char(v_from AT TIME ZONE 'Asia/Ho_Chi_Minh', 'HH24:MI'),
          v_host, v_host, v_room, 'scheduled', v_from, v_to);
  INSERT INTO meeting_participants (meeting_id, user_id, invitation_status)
  SELECT v_id, id, 'accepted' FROM users WHERE employee_code = ANY (v_codes) AND deleted_at IS NULL;
END $$;
COMMIT;
SELECT m.title AS "Cuộc họp thử", r.room_name AS "Phòng", to_char(m.start_time AT TIME ZONE 'Asia/Ho_Chi_Minh', 'HH24:MI DD/MM') AS "Bắt đầu",
       to_char(m.end_time AT TIME ZONE 'Asia/Ho_Chi_Minh', 'HH24:MI') AS "Kết thúc", (SELECT string_agg(u.full_name, ', ') FROM meeting_participants p JOIN users u ON u.id = p.user_id WHERE p.meeting_id = m.id) AS "Người được mời"
  FROM meetings m JOIN rooms r ON r.id = m.room_id WHERE m.meeting_code LIKE 'HOPTHU-%' ORDER BY m.start_time;
