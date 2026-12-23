export type LiveState = 'upcoming' | 'live' | 'ended';
export type LiveShareKind = 'account' | 'password';

export interface LiveMeeting {
  id: string;
  title: string;
  roomId: string | null;
  roomName: string | null;
  status: string;
  startTime: Date;
  endTime: Date;
  actualStartTime: Date | null;
  actualEndTime: Date | null;
  organizerId: string;
  hostId: string | null;
  deletedAt: Date | null;
}

export interface LiveShare {
  id: string;
  meetingId: string;
  kind: LiveShareKind;
  tokenHash: string;
  passwordHash: string | null;
  recipientName: string | null;
  revokedAt: Date | null;
}

/** Người gọi: tài khoản SAVP, hoặc người xem đã mở khóa link bằng mật khẩu. */
export type LiveViewer =
  | { kind: 'user'; userId: string }
  | { kind: 'link'; shareId: string; sessionId: string };

export type LiveRole = 'manager' | 'host' | 'recipient' | 'link';

export interface LiveAccess {
  meeting: LiveMeeting;
  state: LiveState;
  role: LiveRole;
  shareId: string | null;
}
