import { Injectable } from '@nestjs/common';
import { LIVE_CACHE_MS } from '../meeting-live.constants.js';
import {
  AttendeeRow,
  MeetingLiveRepository,
} from '../meeting-live.repository.js';
import type { LiveMeeting, LiveState } from '../meeting-live.types.js';
import { liveWindow } from '../utils/live-window.util.js';

export interface LivePerson {
  userId: string;
  fullName: string;
  status: 'present' | 'left' | 'not_arrived';
  checkInTime: string | null;
}

export interface LiveSummary {
  state: LiveState;
  title: string;
  roomName: string | null;
  startTime: string;
  endTime: string;
  updatedAt: string;
  arrived: number;
  total: number;
  present: number;
  left: number;
  people: LivePerson[];
}

/**
 * Số người của cuộc họp, chỉ lấy từ điểm danh bằng khuôn mặt của người trong danh sách họp.
 * Không dùng vạch đếm của camera: các vạch hiện có cắt ngang hành lang chứ không ở cửa phòng.
 */
@Injectable()
export class LiveSummaryService {
  private readonly cache = new Map<
    string,
    { at: number; value: Promise<LiveSummary> }
  >();

  constructor(private readonly repo: MeetingLiveRepository) {}

  get(meeting: LiveMeeting): Promise<LiveSummary> {
    const now = Date.now();
    for (const [id, entry] of this.cache) {
      if (now - entry.at >= LIVE_CACHE_MS) this.cache.delete(id);
    }
    const hit = this.cache.get(meeting.id);
    if (hit) return hit.value;
    const value = this.load(meeting);
    this.cache.set(meeting.id, { at: now, value });
    value.catch(() => this.cache.delete(meeting.id));
    return value;
  }

  async countArrived(
    meetingIds: string[],
  ): Promise<Map<string, { arrived: number; total: number }>> {
    const out = new Map<string, { arrived: number; total: number }>();
    for (const id of meetingIds) out.set(id, { arrived: 0, total: 0 });
    if (meetingIds.length === 0) return out;
    for (const row of await this.repo.countArrived(meetingIds)) {
      out.set(row.meetingId, { arrived: row.arrived, total: row.total });
    }
    return out;
  }

  private async load(meeting: LiveMeeting): Promise<LiveSummary> {
    const people = (await this.repo.attendees([meeting.id])).map(
      (row): LivePerson => ({
        userId: row.userId,
        fullName: row.fullName,
        status: statusOf(row),
        checkInTime: row.checkInTime?.toISOString() ?? null,
      }),
    );
    const count = (status: LivePerson['status']) =>
      people.filter((p) => p.status === status).length;
    const present = count('present');
    const left = count('left');
    return {
      state: liveWindow(meeting),
      title: meeting.title,
      roomName: meeting.roomName,
      startTime: meeting.startTime.toISOString(),
      endTime: meeting.endTime.toISOString(),
      updatedAt: new Date().toISOString(),
      arrived: present + left,
      total: people.length,
      present,
      left,
      people,
    };
  }
}

function statusOf(row: AttendeeRow): LivePerson['status'] {
  if (!row.attendanceStatus) return 'not_arrived';
  if (row.lastDirection)
    return row.lastDirection === 'leave' ? 'left' : 'present';
  return row.attendanceStatus === 'left_early' ? 'left' : 'present';
}
