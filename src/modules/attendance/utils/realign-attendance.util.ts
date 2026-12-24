import type { EntityManager } from 'typeorm';
import { computeLateFlags, type LateFlags } from './compute-late-flags.util.js';

export interface MeetingSlot {
  start: Date;
  end: Date;
}

/**
 * Một lượt điểm danh còn đúng không khi cuộc họp đổi giờ; null = không còn thuộc cuộc họp này.
 * Khung mới còn chạm khung cũ là cùng một buổi, chỉ lùi hoặc sửa giờ: người đã tới vẫn là đã tới,
 * chỉ tính lại đúng giờ hay trễ. Không chạm nhau là buổi khác, phải điểm danh lại.
 */
export function realignCheckIn(
  checkIn: Date,
  old: MeetingSlot,
  next: MeetingSlot,
  graceMinutes: number,
): Pick<LateFlags, 'isLate' | 'lateMinutes'> | null {
  const sameSession = next.start < old.end && old.start < next.end;
  if (!sameSession || checkIn > next.end) return null;
  const { isLate, lateMinutes } = computeLateFlags(
    checkIn,
    next.start,
    null,
    null,
    graceMinutes,
  );
  return { isLate, lateMinutes };
}

/**
 * Tính lại điểm danh tự động (camera, máy điểm danh) sau khi cuộc họp đổi giờ. Bản ghi đã có người
 * xác nhận giữ nguyên. Người bị bỏ bản ghi mà có mặt trong khung mới thì camera hoặc job đối soát
 * ghi lại từ lượt thấy gốc.
 */
export async function realignAttendance(
  manager: EntityManager,
  meetingId: string,
  old: MeetingSlot,
  next: MeetingSlot,
  graceMinutes: number,
): Promise<void> {
  const rows: Array<{ id: string; check_in_time: Date | string }> =
    await manager.query(
      `SELECT id, check_in_time FROM attendance_records
        WHERE meeting_id = $1 AND verified_by IS NULL AND attendance_source = 'camera'
          AND attendance_status IN ('present', 'late') AND check_in_time IS NOT NULL
          FOR UPDATE`,
      [meetingId],
    );
  const results = rows.map((r) => ({
    id: r.id,
    flags: realignCheckIn(new Date(r.check_in_time), old, next, graceMinutes),
  }));

  const dropped = results.filter((r) => !r.flags).map((r) => r.id);
  if (dropped.length) {
    await manager.query(
      `DELETE FROM attendance_records WHERE id = ANY($1::uuid[])`,
      [dropped],
    );
  }
  const kept = results.filter((r) => r.flags);
  if (kept.length) {
    await manager.query(
      `UPDATE attendance_records ar
          SET is_late = v.is_late, late_minutes = v.late_minutes,
              attendance_status = CASE WHEN v.is_late THEN 'late' ELSE 'present' END,
              updated_at = now()
         FROM unnest($1::uuid[], $2::boolean[], $3::int[]) AS v(id, is_late, late_minutes)
        WHERE ar.id = v.id`,
      [
        kept.map((r) => r.id),
        kept.map((r) => r.flags!.isLate),
        kept.map((r) => r.flags!.lateMinutes),
      ],
    );
  }
}
