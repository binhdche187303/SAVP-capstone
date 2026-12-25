import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Ba việc trước đây gắn cứng theo tên vai trò nay thành quyền để chỉnh ở màn Vai trò & Phân quyền.
 * Cấp sẵn cho đúng các vai trò đang làm được, nên không ai đổi phạm vi khi nâng cấp.
 * Kèm theo: tên các quyền còn lẫn tiếng Anh / thuật ngữ được viết lại.
 */
const NEW_PERMISSIONS: Array<{ code: string; action: string; name: string; roles: string[] }> = [
  { code: 'attendance.report.read.all', action: 'read', name: 'Xem điểm chuyên cần toàn trường', roles: ['SYSTEM_ADMIN', 'BUSINESS_ADMIN'] },
  { code: 'attendance.report.read.unit', action: 'read', name: 'Xem điểm chuyên cần đơn vị mình quản lý', roles: ['MANAGER'] },
  { code: 'attendance.manage.any', action: 'manage', name: 'Duyệt lý do và sửa điểm danh mọi cuộc họp', roles: ['SYSTEM_ADMIN', 'BUSINESS_ADMIN'] },
];

/** [mã quyền, tên cũ, tên mới] — chỉ đổi khi tên đang đúng là tên cũ. */
const RENAMES: Array<[string, string, string]> = [
  ['accounts.user.import', 'Import tài khoản nhân viên bằng Excel', 'Nhập tài khoản nhân viên từ Excel'],
  ['accounts.user.manage', 'Quản trị/lọc danh sách tài khoản', 'Xem và quản lý danh sách tài khoản'],
  ['accounts.user.list', 'Tìm kiếm/danh sách người dùng', 'Tìm người dùng khi chọn thành viên'],
  ['account.partner.import', 'Import Excel tài khoản đối tác', 'Nhập tài khoản đối tác từ Excel'],
  ['account.biometric.download', 'Tải ảnh sinh trắc học submission', 'Tải ảnh sinh trắc học đã nộp'],
  ['anpr.vehicle.admin_delete', 'Admin xoá biển số hộ user', 'Xóa biển số hộ người dùng'],
  ['anpr.vehicle.admin_read', 'Admin xem & tra cứu phương tiện', 'Xem và tra cứu phương tiện đã đăng ký'],
  ['anpr.vehicle.admin_register', 'Đăng ký biển số hộ người dùng (admin)', 'Đăng ký biển số hộ người dùng'],
  ['anpr.vehicle.history_view', 'Xem lịch sử ra vào biển số (admin)', 'Xem lịch sử ra vào của mọi biển số'],
  ['anpr.vehicle.unknown_view', 'Xem danh sách biển số lạ (admin)', 'Xem danh sách biển số lạ'],
  ['analytics.audit_activity.read', 'Xem hoạt động nhật ký hệ thống theo giờ (Dashboard)', 'Xem biểu đồ hoạt động hệ thống theo giờ'],
  ['analytics.overview.read', 'Xem dashboard tổng quan hệ thống', 'Xem số liệu tổng quan hệ thống'],
  ['analytics.room.read', 'Xem dashboard sử dụng phòng họp', 'Xem thống kê sử dụng phòng họp'],
  ['analytics.security_alerts.read', 'Xem xu hướng cảnh báo an ninh theo ngày (Dashboard)', 'Xem biểu đồ cảnh báo an ninh theo ngày'],
  ['campus_dashboard.manager_summary.read', 'Xem dashboard tổng hợp cho Manager', 'Xem trang chủ trưởng đơn vị'],
  ['campus_dashboard.employee_summary.read', 'Xem dashboard tổng hợp cá nhân', 'Xem trang chủ cá nhân'],
  ['campus_dashboard.business_admin_summary.read', 'Xem dashboard tổng hợp toàn tổ chức', 'Xem trang chủ tổng hợp toàn trường'],
  ['campus_dashboard.overview.read', 'Xem dashboard điều hành khuôn viên', 'Xem trang điều hành khuôn viên'],
  ['campus_dashboard.traffic.read', 'Xem lưu lượng và heatmap khu vực', 'Xem lưu lượng và bản đồ nhiệt khu vực'],
  ['face.unmapped.map', 'Liên kết person Face Server với user', 'Gán khuôn mặt chưa xác định cho người dùng'],
  ['face.unmapped.read', 'Xem person chưa map', 'Xem khuôn mặt chưa gán người dùng'],
  ['face.stranger.review', 'Xác nhận lại người lạ (hậu kiểm AI)', 'Xác nhận lại người lạ'],
  ['hgvision.camera.read', 'Xem camera HGVision (danh sách, tình trạng, live)', 'Xem camera trực tiếp và tình trạng camera'],
  ['hgvision.camera.write', 'Thêm camera sang HGVision', 'Thêm camera vào máy chủ HGVision'],
  ['iot_devices:configure_face_server', 'Cấu hình / xoay token Face Server', 'Cấu hình máy chủ nhận diện khuôn mặt'],
  ['iot_devices:configure_rtsp', 'Cấu hình RTSP cho IP Camera', 'Cấu hình đường truyền hình ảnh của camera'],
  ['iot.device.probe', 'Probe trạng thái online/offline thiết bị IoT', 'Kiểm tra kết nối thiết bị'],
  ['ivss.presence.read', 'Xem presence từ IVSS', 'Xem hiện diện trong phòng từ camera'],
  ['ivss.health.read', 'Xem tình trạng IVSS', 'Xem tình trạng hệ thống camera'],
  ['ivss.access_log.read', 'Xem nhật ký ra/vào phòng (IVSS)', 'Xem nhật ký ra/vào phòng'],
  ['ivss.portrait.manage', 'Quản trị đồng bộ kho chân dung thường trực (IVSS)', 'Đồng bộ kho ảnh chân dung sang camera'],
  ['meeting.session.extension.override', 'Override yêu cầu gia hạn', 'Quyết định gia hạn thay người duyệt'],
  ['meeting.live.manage', 'Xem live và chia sẻ link mọi cuộc họp', 'Xem trực tiếp và chia sẻ link mọi cuộc họp'],
  ['meeting.participant.import', 'Import thành viên cuộc họp bằng Excel', 'Nhập thành viên cuộc họp từ Excel'],
  ['meeting.participant.override_capacity', 'Ghi đè sức chứa phòng họp', 'Cho phép vượt sức chứa phòng họp'],
  ['meeting.read.all', 'Xem danh sách tất cả cuộc họp (admin)', 'Xem mọi cuộc họp'],
  ['meeting.minutes.link_resources', 'Liên kết bản ghi hình/transcript với biên bản', 'Gắn bản ghi hình, lời thoại vào biên bản'],
  ['recording.files.manage', 'Quản lý hiển thị file phương tiện', 'Quản lý hiển thị tệp ghi âm, ghi hình'],
  ['recording.files.play', 'Phát lại file phương tiện', 'Phát lại tệp ghi âm, ghi hình'],
  ['recording.files.read', 'Xem danh sách/chi tiết file phương tiện', 'Xem danh sách tệp ghi âm, ghi hình'],
  ['recording.video.start', 'Bắt đầu ghi hình từ IP camera', 'Bắt đầu ghi hình từ camera'],
  ['recording.video.stop', 'Dừng ghi hình từ IP camera', 'Dừng ghi hình từ camera'],
  ['room.early_vacancy.configure', 'Cấu hình luật early-vacancy', 'Cấu hình báo phòng trống sớm'],
  ['room.noshow.configure', 'Cấu hình luật no-show', 'Cấu hình báo phòng đặt nhưng không họp'],
  ['room.noshow.read', 'Liệt kê no-show case', 'Xem danh sách phòng đặt nhưng không họp'],
  ['room.noshow.release', 'Giải phóng phòng do no-show', 'Trả phòng đặt nhưng không họp'],
  ['room.noshow.update', 'Cập nhật trạng thái no-show', 'Xử lý phòng đặt nhưng không họp'],
  ['room.utilization.read', 'Xem trạng thái sử dụng phòng realtime', 'Xem trạng thái sử dụng phòng tức thời'],
  ['transcript.read', 'Xem transcript cuộc họp', 'Xem lời thoại cuộc họp'],
  ['transcript.update', 'Sửa transcript thủ công', 'Sửa lời thoại cuộc họp'],
  ['transcript.speaker_tag', 'Gán tên hàng loạt cho cụm giọng nói', 'Gán tên người nói trong lời thoại'],
  ['zones.gate_log.read', 'Admin xem & tra cứu lịch sử ra/vào cổng', 'Tra cứu lịch sử ra/vào và di chuyển'],
  ['audit.system.read', 'Xem nhật ký kiểm tra hệ thống', 'Xem nhật ký hệ thống'],
  ['visitor.desk.use', 'Dùng quầy lễ tân khách (đăng ký vãng lai, check-in/out, chụp ảnh)', 'Tiếp khách tại cổng (đăng ký, ghi giờ vào/ra, chụp ảnh)'],
];

export class AddAttendanceScopePermissions20261225000001 implements MigrationInterface {
  name = 'AddAttendanceScopePermissions20261225000001';

  public async up(q: QueryRunner): Promise<void> {
    for (const p of NEW_PERMISSIONS) {
      await q.query(
        `INSERT INTO permissions (permission_code, permission_name, module_code, action_code, description, is_active)
         SELECT $1::varchar, $2::varchar, 'attendance', $3::varchar, $2::varchar, true
          WHERE NOT EXISTS (SELECT 1 FROM permissions WHERE permission_code = $1::varchar)`,
        [p.code, p.name, p.action],
      );
      await q.query(
        `INSERT INTO role_permissions (role_id, permission_id, granted_at)
         SELECT r.id, p.id, now() FROM roles r CROSS JOIN permissions p
          WHERE p.permission_code = $1::varchar AND r.role_code = ANY($2::varchar[])
            AND NOT EXISTS (SELECT 1 FROM role_permissions rp WHERE rp.role_id = r.id AND rp.permission_id = p.id)`,
        [p.code, p.roles],
      );
    }
    await this.rename(q, RENAMES);
  }

  public async down(q: QueryRunner): Promise<void> {
    await this.rename(q, RENAMES.map(([code, before, after]) => [code, after, before]));
    const codes = NEW_PERMISSIONS.map((p) => p.code);
    await q.query(
      `DELETE FROM role_permissions WHERE permission_id IN (SELECT id FROM permissions WHERE permission_code = ANY($1::varchar[]))`,
      [codes],
    );
    await q.query(`DELETE FROM permissions WHERE permission_code = ANY($1::varchar[])`, [codes]);
  }

  private async rename(q: QueryRunner, rows: Array<[string, string, string]>): Promise<void> {
    await q.query(
      `UPDATE permissions p SET permission_name = n.after, updated_at = now()
         FROM unnest($1::varchar[], $2::varchar[], $3::varchar[]) AS n(code, before, after)
        WHERE p.permission_code = n.code AND p.permission_name = n.before`,
      [rows.map((r) => r[0]), rows.map((r) => r[1]), rows.map((r) => r[2])],
    );
  }
}
