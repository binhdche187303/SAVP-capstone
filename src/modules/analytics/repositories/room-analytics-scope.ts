import { DataSource } from 'typeorm';
import { RoomType } from '../../rooms/entities/room.entity';
import {
  filterValues,
  type FilterSelection,
} from '../../../common/utils/filter-selection';

/**
 * Nguồn lịch sử dụng phòng hợp nhất cho thống kê hiệu suất:
 * 1. Bản ghi đặt phòng hợp lệ trong `room_bookings`.
 * 2. Cuộc họp hợp lệ trong `meetings` có `room_id` nhưng không có dòng `room_bookings`
 *    (vd: lịch đồng bộ từ VPĐT — giữ nguyên luồng sync, không vướng ràng buộc chống trùng giờ).
 */
export const EFFECTIVE_ROOM_BOOKINGS_CTE = `
  effective_room_bookings AS (
    SELECT
      rb.id AS booking_id,
      rb.meeting_id,
      rb.room_id,
      rb.reserved_start_time,
      rb.reserved_end_time,
      rb.status AS booking_status
    FROM room_bookings rb
    INNER JOIN meetings m ON m.id = rb.meeting_id
    WHERE rb.status IN ('approved', 'active', 'completed', 'released')
      AND m.deleted_at IS NULL
    UNION ALL
    SELECT
      NULL::uuid AS booking_id,
      m.id AS meeting_id,
      m.room_id,
      m.start_time AS reserved_start_time,
      m.end_time AS reserved_end_time,
      CASE
        WHEN m.status = 'completed' THEN 'completed'
        WHEN m.status = 'in_progress' THEN 'active'
        ELSE 'approved'
      END AS booking_status
    FROM meetings m
    WHERE m.deleted_at IS NULL
      AND m.room_id IS NOT NULL
      AND m.status IN ('scheduled', 'in_progress', 'completed')
      AND m.end_time > m.start_time
      AND NOT EXISTS (
        SELECT 1 FROM room_bookings rb0 WHERE rb0.meeting_id = m.id
      )
  )
`;

/** Intersect analytics filters with the viewer's existing room scope. */
export async function filterRoomAnalyticsScope(
  dataSource: DataSource,
  scopeRoomIds: string[] | null,
  roomType: RoomType,
  siteName?: FilterSelection<string>,
): Promise<string[]> {
  if (scopeRoomIds?.length === 0) return [];

  const sites = filterValues(siteName);
  const rows: { id: string }[] = await dataSource.query(
    `SELECT id FROM rooms
     WHERE deleted_at IS NULL AND room_type = $1
       AND ($2::uuid[] IS NULL OR id = ANY($2::uuid[]))
       AND ($3::text[] IS NULL OR site_name = ANY($3::text[]))`,
    [roomType, scopeRoomIds, sites.length ? sites : null],
  );
  return rows.map((room) => room.id);
}
