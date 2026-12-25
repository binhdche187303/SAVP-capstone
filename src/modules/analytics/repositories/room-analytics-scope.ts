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

/**
 * Khoảng có người trong cuộc họp `m` theo điểm danh: người vào sớm nhất → lần nhận diện muộn nhất,
 * kẹp trong lịch ±30 phút. Dùng với `LEFT JOIN … seen ON true`. Không ai điểm danh thì không ra dòng
 * nào: LEAST/GREATEST bỏ qua giá trị trống, nếu vẫn ra một dòng sẽ thành "dùng trọn lịch + 1 giờ".
 */
export const MEETING_PRESENCE_LATERAL = `LATERAL (
      SELECT GREATEST(MIN(p.first_at), m.start_time - interval '30 minutes') AS first_at,
             LEAST(MAX(p.last_at), m.end_time + interval '30 minutes') AS last_at
      FROM (
        SELECT COALESCE(ar.check_in_time, ar.first_detected_at) AS first_at,
               COALESCE(ar.check_out_time, ar.last_detected_at, ar.check_in_time) AS last_at
        FROM attendance_records ar
        WHERE ar.meeting_id = m.id AND ar.attendance_status <> 'invalidated'
      ) p
      WHERE p.first_at < m.end_time + interval '30 minutes'
        AND p.last_at > m.start_time - interval '30 minutes'
      HAVING COUNT(*) > 0
    )`;

/**
 * Số giờ của khoảng có người [first, last] nằm trong khung đã đặt [start, end]: đến sớm hay về muộn
 * không làm phòng vượt 100%. Nơi gọi phải tự kiểm tra first/last có giá trị (LEAST/GREATEST bỏ qua NULL).
 */
export const hoursWithinSql = (
  first: string,
  last: string,
  start: string,
  end: string,
): string =>
  `GREATEST(0, EXTRACT(EPOCH FROM (LEAST(${last}, ${end}) - GREATEST(${first}, ${start}))) / 3600)`;

/**
 * Giờ dùng phòng thật, cùng tên cột với `room_booking_usages`:
 * 1. Lượt đặt phòng: số liệu ghi sẵn trong `room_booking_usages`.
 * 2. Cuộc họp không có lượt đặt (lịch VPĐT) đã kết thúc: từ người vào sớm nhất đến lần nhận diện
 *    muộn nhất; không ai điểm danh thì lấy giờ bắt đầu/kết thúc thật của cuộc họp.
 *    Cùng cách tính với báo cáo "Sử dụng phòng họp" ở trung tâm báo cáo.
 */
export const EFFECTIVE_ROOM_USAGES_CTE = `
  effective_room_usages AS (
    SELECT
      u.booking_id,
      u.meeting_id,
      rb.room_id,
      rb.reserved_start_time,
      rb.reserved_end_time,
      u.actual_start_time,
      u.actual_end_time,
      u.first_presence_at,
      u.last_presence_at
    FROM room_booking_usages u
    INNER JOIN room_bookings rb ON rb.id = u.booking_id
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
      CASE WHEN seen.first_at IS NULL THEN m.actual_start_time END AS actual_start_time,
      CASE WHEN seen.first_at IS NULL THEN m.actual_end_time END AS actual_end_time,
      seen.first_at AS first_presence_at,
      seen.last_at AS last_presence_at
    FROM meetings m
    LEFT JOIN ${MEETING_PRESENCE_LATERAL} seen ON true
    WHERE m.deleted_at IS NULL
      AND m.room_id IS NOT NULL
      AND m.status = 'completed'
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
