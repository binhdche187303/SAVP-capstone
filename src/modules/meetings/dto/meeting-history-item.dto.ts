import { ScheduleRoomDto } from './schedule-room.dto.js';

export class MeetingHistoryItemDto {
  meetingId: string;
  title: string;
  startTime: string;
  endTime: string;
  status: string;
  room: ScheduleRoomDto | null;
  /** Địa điểm ghi trên VPĐT, dùng khi cuộc họp không gắn phòng (họp ngoài trường). */
  externalLocation?: string | null;
  organizerName: string;
  durationMinutes: number;
  /** Lịch tuần UEL: UNIT | SCHOOL_LEADERSHIP | SCHOOL_OTHER. */
  calendarType?: string;
  /** Tình trạng điểm danh của CHÍNH người xem (cùng cách xếp loại với báo cáo điểm chuyên cần). */
  myAttendance?: MyMeetingAttendanceDto | null;

  constructor(data: MeetingHistoryItemDto) {
    this.meetingId = data.meetingId;
    this.title = data.title;
    this.startTime = data.startTime;
    this.endTime = data.endTime;
    this.status = data.status;
    this.room = data.room;
    this.externalLocation = data.externalLocation ?? null;
    this.organizerName = data.organizerName;
    this.durationMinutes = data.durationMinutes;
    this.calendarType = data.calendarType;
    this.myAttendance = data.myAttendance ?? null;
  }
}

export interface MyMeetingAttendanceDto {
  /** present | late | left_early | absent | excused | not_arrived | upcoming | not_tracked | not_participant */
  category: string;
  checkInTime: string | null;
  checkOutTime: string | null;
  lateMinutes: number | null;
}
