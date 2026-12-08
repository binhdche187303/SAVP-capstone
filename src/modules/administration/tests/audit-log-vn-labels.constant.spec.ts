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
        'Xem thống kê new metric',
      );
    });

    it('keeps unmapped words untranslated in the fallback path', () => {
      expect(translateActionTypeToVn('foo_bar.baz')).toBe('Foo bar baz');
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
      expect(translateEntityTypeToVn('meeting')).toBe('meeting');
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
