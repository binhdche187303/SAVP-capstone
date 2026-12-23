/**
 * Quyền chỉ vai trò SYSTEM_ADMIN được giữ (khách chốt 23/12/2026): xem hình mọi phòng họp, tạo
 * link kèm mật khẩu cho người ngoài và quản lý máy điểm danh. Các màn hình này chỉ có ở khu
 * Quản trị hệ thống, nên không cho gán sang vai trò khác. FE: src/config/permissionVisibility.js.
 */
export const SYSTEM_ADMIN_ONLY_PERMISSIONS: ReadonlySet<string> = new Set([
  'meeting.live.manage',
  'attendance.kiosk.manage',
]);
