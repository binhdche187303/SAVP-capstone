export interface Kiosk {
  id: string;
  name: string;
  /** null khi phòng đã bị xóa khỏi hệ thống. */
  roomId: string | null;
  roomName: string | null;
}

/** Phần người quản lý nhập khi thêm hoặc sửa máy. */
export interface KioskInput {
  name: string;
  roomId: string;
  note: string | null;
}

export interface KioskListItem extends Kiosk {
  note: string | null;
  paired: boolean;
  lastSeenAt: Date | null;
  createdAt: Date;
  revokedAt: Date | null;
}

export interface KioskScanItem {
  id: string;
  scannedAt: Date;
  fullName: string;
  meetingTitle: string;
  score: number;
  hasPhoto: boolean;
}

export interface KioskMeeting {
  id: string;
  title: string;
  hostName: string | null;
  startTime: Date;
  endTime: Date;
  actualEndTime: Date | null;
  status: string;
  attendanceEnabled: boolean;
  arrived: number;
  total: number;
}

export type ScanResult =
  | { outcome: 'checked_in'; name: string; at: Date; lateMinutes: number }
  | { outcome: 'already'; name: string; at: Date | null }
  /** Chủ trì đã sửa tay thành vắng: máy không tự đổi lại. */
  | { outcome: 'locked' }
  /** Hai kết quả này cố ý không kèm tên. */
  | { outcome: 'not_invited' | 'unknown' }
  | { outcome: 'no_meeting' };
