type MeetingOwners = {
  organizerId?: string | null;
  hostId?: string | null;
  secretaryId?: string | null;
};

/** Người tạo, chủ trì hoặc thư ký: được thêm, gỡ, nhập danh sách người dự của cuộc họp đó. */
export const isMeetingOwner = (
  meeting: MeetingOwners,
  userId: string,
): boolean =>
  [meeting.organizerId, meeting.hostId, meeting.secretaryId].includes(userId);

/** Quyền quản lý cuộc họp của người khác (Quản trị nghiệp vụ). */
export const MANAGE_ANY_MEETING = 'meeting.cancel.any';
