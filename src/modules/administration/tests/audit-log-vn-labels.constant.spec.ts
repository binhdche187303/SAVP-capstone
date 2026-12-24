import {
  translateActionTypeToVn,
  translateEntityTypeToVn,
  translateSeverityToVn,
} from '../constants/audit-log-vn-labels.constant.js';

/**
 * Unit tests cho bảng dịch tiếng Việt dùng trong export audit-logs XLSX
 * (Docs/Nam_Sent/be-audit-log-export-requirement.md §2, yêu cầu FE 2026-08-12).
 */
describe('audit-log-vn-labels.constant', () => {
  describe('translateActionTypeToVn', () => {
    it.each([
      ['delete', 'zones', 'Xóa khu vực giám sát'],
      ['update', 'report_schedules', 'Cập nhật lịch báo cáo'],
      ['enable', 'iot_devices', 'Kích hoạt thiết bị'],
      ['disable', 'iot_devices', 'Vô hiệu hóa thiết bị'],
      ['update', 'department', 'Cập nhật phòng ban'],
      ['update', 'meeting', 'Cập nhật cuộc họp'],
      ['create', 'recording_configs', 'Tạo mới cấu hình ghi hình'],
      ['approve', 'meeting_request', 'Phê duyệt yêu cầu đặt phòng họp'],
    ])('describes %s for %s in exports', (action, entity, label) => {
      expect(translateActionTypeToVn(action, entity)).toBe(label);
    });
    it.each([
      ['enable', 'Kích hoạt dữ liệu (chưa xác định đối tượng)'],
      ['disable', 'Vô hiệu hóa dữ liệu (chưa xác định đối tượng)'],
      ['biometric.auto_approve_legacy', 'Tự động duyệt dữ liệu khuôn mặt cũ'],
      ['LOGIN', 'Đăng nhập'],
      ['meeting_create', 'Thêm cuộc họp'],
      ['some_new_create', 'Thao tác khác (some_new_create)'],
      ['anpr_admin_vehicle_registrations_create', 'Thêm đăng ký phương tiện'],
      ['anpr_admin_vehicle_registrations_delete', 'Xóa đăng ký phương tiện'],
      ['anpr_vehicle_registrations_status_update', 'Cập nhật trạng thái đăng ký phương tiện'],
      ['anpr_vehicle_registrations_create', 'Thêm đăng ký phương tiện'],
      ['export_permission_denied', 'Từ chối xuất dữ liệu do không có quyền'],
      ['LOGIN_FAILED', 'Đăng nhập thất bại'],
      ['LOGOUT', 'Đăng xuất'],
      ['CREATE_USER', 'Thêm tài khoản'],
      ['UPDATE_USER', 'Cập nhật tài khoản'],
      ['LOCK_USER', 'Khóa tài khoản'],
      ['UNLOCK_USER', 'Mở khóa tài khoản'],
      ['DELETE_USER', 'Xóa tài khoản'],
      ['REGISTER_DEVICE', 'Đăng ký thiết bị'],
      ['UPDATE_DEVICE', 'Cập nhật thiết bị'],
      ['REMOVE_DEVICE', 'Vô hiệu hóa thiết bị'],
      ['DEVICE_OFFLINE', 'Thiết bị mất kết nối'],
      ['EXPORT_USERS', 'Xuất tệp nhân viên'],
      ['UPDATE_CONFIG', 'Cập nhật cấu hình hệ thống'],
    ])('maps %s -> %s', (raw, expected) => {
      expect(translateActionTypeToVn(raw)).toBe(expected);
    });

    it('is case-insensitive against the lookup table', () => {
      expect(translateActionTypeToVn('login')).toBe('Đăng nhập');
      expect(translateActionTypeToVn('Create_User')).toBe('Thêm tài khoản');
    });

    it('falls back to lowercase + underscore-to-space + keyword translation + capitalize', () => {
      expect(translateActionTypeToVn('view_detail')).toBe('Xem chi tiết dữ liệu (chưa xác định đối tượng)');
      expect(translateActionTypeToVn('read_analytics')).toBe('Xem thống kê');
    });

    it('maps real action codes stored in audit_logs (same labels as FE)', () => {
      expect(translateActionTypeToVn('user_create')).toBe('Thêm tài khoản');
      expect(translateActionTypeToVn('ACCOUNT_LOCK')).toBe('Khóa tài khoản');
      expect(translateActionTypeToVn('auto_offline')).toBe(
        'Thiết bị mất kết nối',
      );
      expect(translateActionTypeToVn('read_analytics_on_time_rate')).toBe(
        'Xem thống kê tỷ lệ đúng giờ',
      );
      expect(translateActionTypeToVn('biometric.download')).toBe(
        'Tải xuống dữ liệu khuôn mặt',
      );
      expect(translateActionTypeToVn('export_audit_logs')).toBe(
        'Xuất nhật ký hệ thống',
      );
      expect(translateActionTypeToVn('expire')).toBe('Hết hạn dữ liệu (chưa xác định đối tượng)');
      expect(translateActionTypeToVn('assign_room')).toBe('Gán phòng');
      expect(translateActionTypeToVn('Assign Room')).toBe('Gán phòng');
    });

    it('translates known prefixes for unmapped codes', () => {
      expect(translateActionTypeToVn('read_analytics_new_metric')).toBe(
        'Thao tác khác (read_analytics_new_metric)',
      );
    });

    it('mã chưa có nhãn không hiện thành câu tiếng Anh', () => {
      expect(translateActionTypeToVn('foo_bar.baz')).toBe(
        'Thao tác khác (foo_bar.baz)',
      );
    });
  });

  describe('translateEntityTypeToVn', () => {
    it.each([
      ['auth', 'Hệ thống xác thực'],
      ['users', 'Quản lý tài khoản'],
      ['iot-devices', 'Giám sát thiết bị IoT'],
      ['rooms', 'Quản lý phòng họp'],
      ['system-configurations', 'Cấu hình hệ thống'],
    ])('maps %s -> %s', (raw, expected) => {
      expect(translateEntityTypeToVn(raw)).toBe(expected);
    });

    it('passes through unmapped entity types unchanged', () => {
      expect(translateEntityTypeToVn('future_unknown_module')).toBe('future_unknown_module');
    });
  });

  describe('translateSeverityToVn', () => {
    it.each([
      ['info', 'Thành công'],
      ['warning', 'Cảnh báo'],
      ['error', 'Thất bại'],
      ['critical', 'Nghiêm trọng'],
    ])('maps %s -> %s', (raw, expected) => {
      expect(translateSeverityToVn(raw)).toBe(expected);
    });
  });
});

test.each([
    ['iot_devices_check_availability_create', 'Kiểm tra kết nối thiết bị'],
    ['iot_devices_enable_create', 'Kích hoạt thiết bị'],
    ['iot_devices_rtsp_config_update', 'Cấu hình luồng hình ảnh thiết bị'],
    ['camera_groups_custom_route_update', 'Cập nhật nhóm camera'],
    ['visitors_custom_route_delete', 'Xóa khách'],
])('exports a Vietnamese label for %s', (code, label) => {
  expect(translateActionTypeToVn(code)).toBe(label);
});

test('translates biometric revocation', () => {
  expect(translateActionTypeToVn('biometric.revoke')).toBe('Thu hồi dữ liệu khuôn mặt');
});

test.each([
  [
    "account.partner.create",
    "Tạo tài khoản đối tác"
  ],
  [
    "configure_floor_plan",
    "Cấu hình ảnh mặt bằng"
  ],
  [
    "remove_floor_plan",
    "Xóa ảnh mặt bằng"
  ],
  [
    "configure_layout",
    "Cấu hình vị trí camera trên sơ đồ"
  ],
  [
    "configure_recording",
    "Cấu hình ghi hình camera"
  ],
  [
    "hgvision_cameras_import_create",
    "Nhập danh sách camera vào HGVision"
  ],
  [
    "anpr_admin_vehicle_registrations_hgvision_sync_create",
    "Đồng bộ đăng ký phương tiện sang HGVision"
  ],
  [
    "notifications_read_update",
    "Đánh dấu thông báo đã đọc"
  ],
  [
    "minutes.ai_draft.generated",
    "Tạo bản nháp biên bản họp tự động"
  ],
  [
    "report_document_export",
    "Xuất báo cáo theo mẫu"
  ],
  [
    "report_template_create",
    "Tạo mẫu báo cáo"
  ],
  [
    "report_template_update",
    "Cập nhật mẫu báo cáo"
  ],
  [
    "report_template_delete",
    "Xóa mẫu báo cáo"
  ],
  [
    "report_schedule_create",
    "Tạo lịch gửi báo cáo"
  ],
  [
    "report_schedule_update",
    "Cập nhật lịch gửi báo cáo"
  ],
  [
    "report_schedule_enable",
    "Kích hoạt lịch gửi báo cáo"
  ],
  [
    "report_schedule_disable",
    "Tạm dừng lịch gửi báo cáo"
  ],
  [
    "report_schedule_duplicate",
    "Sao chép lịch gửi báo cáo"
  ],
  [
    "report_schedule_delete",
    "Xóa lịch gửi báo cáo"
  ],
  [
    "report_schedule_runs_retry_create",
    "Gửi lại báo cáo theo lịch"
  ],
  [
    "visitor_visit_approve",
    "Duyệt lượt khách"
  ],
  [
    "visitor_visit_reject",
    "Từ chối lượt khách"
  ],
  [
    "visitor_visit_cancel",
    "Hủy lượt khách"
  ],
  [
    "visitor_visit_extend",
    "Gia hạn lượt khách"
  ],
  [
    "visitor_visit_check_in",
    "Ghi nhận khách vào khuôn viên"
  ],
  [
    "visitor_visit_check_out",
    "Ghi nhận khách rời khuôn viên"
  ],
  [
    "visitor_visit_reassign_host",
    "Đổi người tiếp khách"
  ],
  [
    "visitor_visit_revoke",
    "Thu hồi quyền ra vào của khách"
  ],
  [
    "visitor_visit_update_access",
    "Cập nhật quyền ra vào của khách"
  ],
  [
    "visitor_visit_photo",
    "Cập nhật ảnh của khách"
  ],
  [
    "visitor_visit_close_manual",
    "Đóng lượt khách thủ công"
  ],
  [
    "visitor_visit_close_not_found",
    "Đóng lượt khách không tìm thấy trong khuôn viên"
  ]
])('translates remaining audit action %s', (code, label) => {
  expect(translateActionTypeToVn(code)).toBe(label);
});

test('describes equipment confirmation', () => {
  expect(translateActionTypeToVn('confirm', 'equipment')).toBe('Xác nhận trang thiết bị');
});

 it.each([
  ['notifications', 'Thông báo'],
  [' Notifications ', 'Thông báo'],
  ['anpr_vehicle_registrations', 'Đăng ký phương tiện'],
  ['recording_configs', 'Cấu hình ghi hình'],
  ['report_schedule_run', 'Lịch sử gửi báo cáo'],
 ])('exports Vietnamese entity label for %s', (code, label) => {
  expect(translateEntityTypeToVn(code)).toBe(label);
 });
