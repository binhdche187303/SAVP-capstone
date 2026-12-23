-- Điểm danh đã ghi cho các cuộc họp thử.
SELECT m.title AS "Cuộc họp", u.full_name AS "Người", a.attendance_status AS "Trạng thái", a.check_in_method AS "Cách ghi",
       to_char(a.check_in_time AT TIME ZONE 'Asia/Ho_Chi_Minh', 'HH24:MI:SS') AS "Giờ", a.late_minutes AS "Trễ (phút)"
  FROM meetings m JOIN attendance_records a ON a.meeting_id = m.id JOIN users u ON u.id = a.user_id
 WHERE m.meeting_code LIKE 'HOPTHU-%' ORDER BY a.check_in_time;
