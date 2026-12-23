import type { HttpException } from '@nestjs/common';
import { liveError } from '../meeting-live.constants.js';
import type { LiveMeeting, LiveState } from '../meeting-live.types.js';

/** Bản nháp và lịch chờ duyệt chưa phải cuộc họp chính thức nên cũng không mở live. */
const CLOSED_STATUSES = ['cancelled', 'completed', 'draft', 'pending_approval'];

export const isCancelled = (
  m: Pick<LiveMeeting, 'status' | 'deletedAt'>,
): boolean => m.status === 'cancelled' || Boolean(m.deletedAt);

export const endedError = (
  m: Pick<LiveMeeting, 'status' | 'deletedAt'>,
): HttpException => {
  const cancelled = isCancelled(m);
  return liveError(
    'LIVE_ENDED',
    cancelled ? 'Cuộc họp đã bị hủy' : 'Cuộc họp đã kết thúc',
    { cancelled },
  );
};

/**
 * Cuộc họp chưa bắt đầu, đang diễn ra hay đã hết. So thẳng với giờ họp, không tin riêng
 * `status`: cron chuyển trạng thái có thể đang tắt.
 */
export function liveWindow(
  m: Pick<
    LiveMeeting,
    | 'status'
    | 'startTime'
    | 'endTime'
    | 'actualStartTime'
    | 'actualEndTime'
    | 'deletedAt'
  >,
  now: Date = new Date(),
): LiveState {
  if (
    m.deletedAt ||
    m.actualEndTime ||
    CLOSED_STATUSES.includes(m.status) ||
    now >= m.endTime
  ) {
    return 'ended';
  }
  const opensAt =
    m.actualStartTime && m.actualStartTime < m.startTime
      ? m.actualStartTime
      : m.startTime;
  return now >= opensAt ? 'live' : 'upcoming';
}
