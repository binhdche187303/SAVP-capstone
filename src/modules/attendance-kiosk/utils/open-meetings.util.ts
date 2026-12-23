import { KIOSK_EARLY_MINUTES } from '../attendance-kiosk.constants.js';
import type { KioskMeeting } from '../attendance-kiosk.types.js';

/**
 * Các cuộc họp máy đang nhận điểm danh: từ 30 phút trước giờ họp tới khi họp xong.
 * Cuộc đã bắt đầu đứng trước (cuộc bắt đầu sau cùng đứng đầu), rồi tới cuộc sắp họp.
 */
export function openMeetings(
  meetings: KioskMeeting[],
  now: Date,
): KioskMeeting[] {
  const t = now.getTime();
  const start = (m: KioskMeeting) => m.startTime.getTime();
  const open = meetings.filter(
    (m) =>
      m.attendanceEnabled &&
      m.status !== 'cancelled' &&
      m.status !== 'completed' &&
      t >= start(m) - KIOSK_EARLY_MINUTES * 60_000 &&
      t <= (m.actualEndTime ?? m.endTime).getTime(),
  );
  const started = open
    .filter((m) => start(m) <= t)
    .sort((a, b) => start(b) - start(a));
  const upcoming = open
    .filter((m) => start(m) > t)
    .sort((a, b) => start(a) - start(b));
  return [...started, ...upcoming];
}
