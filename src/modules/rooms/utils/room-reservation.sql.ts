/**
 * Lịch dùng phòng = lượt đặt phòng còn hiệu lực + cuộc họp gán thẳng vào phòng mà không có lượt
 * đặt. Lịch đồng bộ từ VPĐT thuộc loại thứ hai (`booking_id` NULL): chỉ đọc `room_bookings` thì
 * phòng đang họp vẫn báo trống.
 */
export const ROOM_RESERVATIONS_SQL = `(
  SELECT rb.id AS booking_id, rb.meeting_id, rb.room_id,
         rb.reserved_start_time, rb.reserved_end_time
    FROM room_bookings rb
   WHERE rb.status IN ('approved', 'active')
  UNION ALL
  SELECT NULL::uuid, mr.id, mr.room_id, mr.start_time, mr.end_time
    FROM meetings mr
   WHERE mr.room_id IS NOT NULL AND mr.deleted_at IS NULL
     AND mr.status IN ('scheduled', 'in_progress') AND mr.end_time > mr.start_time
     AND NOT EXISTS (SELECT 1 FROM room_bookings x WHERE x.meeting_id = mr.id)
)`;
