import type { DataSource } from 'typeorm';

export interface NewAttendance {
  meetingId: string;
  userId: string;
  method: 'door_camera' | 'kiosk';
  at: Date;
  /** Lần thấy cuối, khi ghi bù nhiều lượt thấy; bỏ trống = `at`. */
  lastSeenAt?: Date;
  isLate: boolean;
  lateMinutes: number;
}

/**
 * Bản ghi camera nhìn thấy khi tìm theo (cuộc họp, người). Kết quả camera đã bị hủy vẫn tính, để
 * camera không tự ghi lại điều người ta vừa bỏ; bản ghi tay đã bị hủy thì coi như chưa có.
 */
export const CAMERA_RECORD_FILTER = `NOT (attendance_status = 'invalidated' AND attendance_source = 'manual')
             ORDER BY (attendance_status = 'invalidated')`;

/**
 * Tạo bản ghi điểm danh nếu người này chưa có bản ghi nào trong cuộc họp; đã có thì trả null.
 * attendance_records không có ràng buộc duy nhất, nên camera, job đối soát và máy điểm danh
 * cùng thấy một người một lúc sẽ tạo hai bản ghi nếu không khóa. Khóa phải nằm ở câu lệnh
 * RIÊNG: câu INSERT chỉ thấy bản ghi của luồng kia khi nó bắt đầu sau lúc giành được khóa.
 */
export async function insertAttendanceOnce(
  dataSource: DataSource,
  rec: NewAttendance,
): Promise<string | null> {
  return dataSource.transaction(async (m) => {
    await m.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
      `${rec.meetingId}:${rec.userId}`,
    ]);
    const rows: { id: string }[] = await m.query(
      `INSERT INTO attendance_records
         (meeting_id, user_id, check_in_method, attendance_source,
          check_in_time, first_detected_at, last_detected_at,
          is_present, is_late, late_minutes, attendance_status)
       SELECT $1::uuid, $2::uuid, $8::varchar, 'camera', $3::timestamptz, $3::timestamptz,
              $7::timestamptz, true, $4::boolean, $5::int, $6::varchar
        WHERE NOT EXISTS (
          SELECT 1 FROM attendance_records
           WHERE meeting_id = $1::uuid AND user_id = $2::uuid
             AND (attendance_status <> 'invalidated'
                  OR ($8::varchar <> 'kiosk' AND attendance_source <> 'manual')))
       RETURNING id`,
      [
        rec.meetingId,
        rec.userId,
        rec.at,
        rec.isLate,
        rec.lateMinutes,
        rec.isLate ? 'late' : 'present',
        rec.lastSeenAt ?? rec.at,
        rec.method,
      ],
    );
    return rows[0]?.id ?? null;
  });
}
