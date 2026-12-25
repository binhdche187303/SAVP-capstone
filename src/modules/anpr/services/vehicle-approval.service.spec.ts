/* eslint-disable @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/require-await */
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { VehicleApprovalService } from './vehicle-approval.service.js';

describe('VehicleApprovalService', () => {
  const registrations = {
    resync: jest.fn(),
    adminSoftDelete: jest.fn(),
    adminUpdateMetadata: jest.fn(),
    adminSetStatus: jest.fn(),
  };
  const notifications = { createNotification: jest.fn() };
  let db: { query: jest.Mock; transaction: jest.Mock };
  let service: VehicleApprovalService;

  beforeEach(() => {
    jest.clearAllMocks();
    db = {
      query: jest.fn(),
      transaction: jest.fn(async (callback) => callback({ query: db.query })),
    };
    service = new VehicleApprovalService(
      db as never,
      registrations as never,
      notifications as never,
    );
  });

  it('không nhận yêu cầu sửa khi ngoài cửa sổ thời gian', async () => {
    db.query.mockResolvedValueOnce([{ exists: 1 }]).mockResolvedValueOnce([]);
    await expect(
      service.requestChange('u1', 'v1', {
        action: 'update',
        reason: 'Sai biển',
        plateRaw: '30A12345',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(db.query).toHaveBeenCalledTimes(2);
  });

  it('không cho gửi lý do chỉ có khoảng trắng', async () => {
    await expect(
      service.requestChange('u1', 'v1', { action: 'delete', reason: '   ' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(db.query).not.toHaveBeenCalled();
  });

  it('lưu lý do và bản nháp, giữ xe hiện tại nguyên vẹn khi chờ', async () => {
    db.query
      .mockResolvedValueOnce([{ exists: 1 }])
      .mockResolvedValueOnce([{ id: 'v1' }])
      .mockResolvedValueOnce([{ id: 'r1', status: 'pending' }]);
    const result = await service.requestChange('u1', 'v1', {
      action: 'update',
      reason: ' Sai biển ',
      plateRaw: '30A12345',
    });
    expect(result.status).toBe('pending');
    expect(db.query.mock.calls[2][1]).toEqual([
      'v1',
      'u1',
      'update',
      '30A12345',
      null,
      null,
      'Sai biển',
    ]);
    expect(registrations.adminUpdateMetadata).not.toHaveBeenCalled();
  });

  it('không cho hai yêu cầu đang chờ trên cùng xe', async () => {
    db.query
      .mockResolvedValueOnce([{ exists: 1 }])
      .mockResolvedValueOnce([{ id: 'v1' }])
      .mockRejectedValueOnce({ code: '23505' });
    await expect(
      service.requestChange('u1', 'v1', {
        action: 'delete',
        reason: 'Không còn dùng',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('chỉ Admin duyệt mới áp dụng thay đổi', async () => {
    db.query
      .mockResolvedValueOnce([
        {
          id: 'r1',
          vehicle_id: 'v1',
          action: 'update',
          proposed_plate_raw: '30A12345',
          proposed_vehicle_type: null,
          proposed_note: null,
        },
      ])
      .mockResolvedValueOnce([{ id: 'r1', status: 'approved' }]);
    await service.reviewChange('admin', 'r1', { decision: 'approved' });
    expect(registrations.adminUpdateMetadata).toHaveBeenCalledWith('v1', {
      plateRaw: '30A12345',
    });
    expect(db.query.mock.calls[1][1][1]).toBe('approved');
  });

  it('từ chối không thay đổi xe', async () => {
    db.query
      .mockResolvedValueOnce([{ id: 'r1', vehicle_id: 'v1', action: 'delete' }])
      .mockResolvedValueOnce([{ id: 'r1', user_id: 'u1', status: 'rejected' }]);
    await service.reviewChange('admin', 'r1', {
      decision: 'rejected',
      comment: 'Biển không khớp giấy tờ',
    });
    expect(registrations.adminSoftDelete).not.toHaveBeenCalled();
    expect(notifications.createNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        content: expect.stringContaining('Lý do: Biển không khớp giấy tờ'),
      }),
    );
  });

  it('từ chối bắt buộc ghi lý do', async () => {
    for (const call of [
      () => service.reviewChange('admin', 'r1', { decision: 'rejected' }),
      () =>
        service.reviewRegistration('admin', 'v1', {
          decision: 'rejected',
          comment: '  ',
        }),
      () => service.bulkReview('admin', { decision: 'rejected', ids: ['v1'] }),
    ]) {
      await expect(call()).rejects.toBeInstanceOf(BadRequestException);
    }
    expect(db.query).not.toHaveBeenCalled();
  });

  it('cửa sổ bật phải có thời gian hợp lệ', async () => {
    await expect(
      service.setWindow('admin', { enabled: true }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(db.query).not.toHaveBeenCalled();
  });

  it('mở cửa sổ gửi thông báo tới giảng viên, sinh viên và nhân viên với ngày định dạng VN', async () => {
    db.query
      .mockResolvedValueOnce([{ enabled: false }])
      .mockResolvedValueOnce([{ enabled: true }])
      .mockResolvedValueOnce([{ id: 'teacher' }, { id: 'student' }]);
    await service.setWindow('admin', {
      enabled: true,
      startsAt: '2026-12-12T00:00:00Z',
      endsAt: '2026-12-13T00:00:00Z',
    });
    expect(notifications.createNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        recipientUserIds: ['teacher', 'student'],
        content: expect.stringContaining('12/12/2026'),
      }),
    );
  });

  it('Admin xử lý khẩn cấp phải ghi lý do', async () => {
    await expect(
      service.emergencyChange('admin', 'v1', { action: 'delete', reason: ' ' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(registrations.adminSoftDelete).not.toHaveBeenCalled();
  });

  it('Admin không dùng xử lý khẩn cấp cho xe đang pending đăng ký mới', async () => {
    db.query.mockResolvedValueOnce([
      { id: 'v1', user_id: 'u1', status: 'pending', plate_raw: '30A-12345' },
    ]);
    await expect(
      service.emergencyChange('admin', 'v1', {
        action: 'status',
        newStatus: 'active',
        reason: 'Kích hoạt nhanh',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(registrations.adminSetStatus).not.toHaveBeenCalled();
  });

  it('emergencyChange áp dụng thay đổi trước, đóng pending cũ và ghi approved + review_history', async () => {
    db.query
      .mockResolvedValueOnce([
        { id: 'v1', user_id: 'u1', status: 'active', plate_raw: '30A-12345' },
      ])
      .mockResolvedValueOnce([]) // close stale pending
      .mockResolvedValueOnce([{ id: 'cr-em', status: 'approved' }]) // insert approved
      .mockResolvedValueOnce([]); // insert review_history
    const res = await service.emergencyChange('admin', 'v1', {
      action: 'update',
      plateRaw: '51K-99999',
      vehicleType: 'CAR',
      reason: 'Đổi biển gấp',
    });
    expect(registrations.adminUpdateMetadata).toHaveBeenCalledWith('v1', {
      plateRaw: '51K-99999',
      vehicleType: 'car',
    });
    expect(res.status).toBe('approved');
    expect(db.query).toHaveBeenCalledTimes(4);
  });

  it('emergencyChange lỗi validate/trùng biển không để lại bản ghi pending mồ côi', async () => {
    db.query.mockResolvedValueOnce([
      { id: 'v1', user_id: 'u1', status: 'active', plate_raw: '30A-12345' },
    ]);
    registrations.adminUpdateMetadata.mockRejectedValueOnce(
      new ConflictException('Biển số trùng'),
    );
    await expect(
      service.emergencyChange('admin', 'v1', {
        action: 'update',
        plateRaw: '51K-88888',
        reason: 'Đổi biển',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(db.transaction).not.toHaveBeenCalled();
  });

  it('requestChange từ chối khi thông tin mới không có thay đổi nào', async () => {
    db.query.mockResolvedValueOnce([{ exists: 1 }]).mockResolvedValueOnce([
      {
        id: 'v1',
        plate_raw: '30A-12345',
        plate_number: '30A12345',
        vehicle_type: 'car',
        note: 'Xe đen',
      },
    ]);
    await expect(
      service.requestChange('u1', 'v1', {
        action: 'update',
        plateRaw: '30A-12345',
        vehicleType: 'CAR',
        note: 'Xe đen',
        reason: 'Sửa lại',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(db.query).toHaveBeenCalledTimes(2);
  });

  it('setWindow chỉ gửi thông báo tới user đang có xe đã duyệt', async () => {
    db.query
      .mockResolvedValueOnce([{ enabled: false }])
      .mockResolvedValueOnce([{ enabled: true }])
      .mockResolvedValueOnce([{ id: 'owner-1' }]);
    await service.setWindow('admin', {
      enabled: true,
      startsAt: '2026-12-12T00:00:00Z',
      endsAt: '2026-12-13T00:00:00Z',
    });
    expect(String(db.query.mock.calls[2][0])).toContain(
      'JOIN vehicle_registrations vr',
    );
    expect(notifications.createNotification).toHaveBeenCalledWith(
      expect.objectContaining({ recipientUserIds: ['owner-1'] }),
    );
  });

  it('user tự hủy yêu cầu sửa/xóa đang pending của mình', async () => {
    db.query.mockResolvedValueOnce([{ id: 'r1' }]);
    const res = await service.cancelMyChangeRequest('u1', 'r1');
    expect(res).toEqual({ id: 'r1' });
    expect(db.query.mock.calls[0][1]).toEqual(['r1', 'u1']);
  });

  // UPDATE/DELETE ... RETURNING chạy qua TypeORM trả về cặp [các dòng, số dòng].
  it('không có yêu cầu nào để hủy thì báo không tìm thấy, không báo đã hủy', async () => {
    db.query.mockResolvedValueOnce([[], 0]);
    await expect(service.cancelMyChangeRequest('u1', 'r-la')).rejects.toThrow('Không tìm thấy yêu cầu đang chờ duyệt để hủy');
  });

  it('duyệt xong yêu cầu xóa thì báo cho đúng chủ xe', async () => {
    const change = { id: 'r1', vehicle_id: 'v1', user_id: 'chu-xe', action: 'delete', status: 'pending' };
    db.query
      .mockResolvedValueOnce([change])
      .mockResolvedValueOnce([[{ ...change, status: 'rejected' }], 1])
      .mockResolvedValueOnce([]);
    await expect(service.reviewChange('admin', 'r1', { decision: 'rejected', comment: 'Thiếu giấy tờ' })).resolves.toMatchObject({ status: 'rejected' });
    expect(notifications.createNotification).toHaveBeenCalledWith(
      expect.objectContaining({ recipientUserIds: ['chu-xe'], content: expect.stringContaining('Yêu cầu xóa xe đã bị từ chối') }),
    );
  });

  it('lưu thời gian chỉnh sửa trả về đúng một bản ghi', async () => {
    db.query.mockResolvedValueOnce([{ enabled: true }]).mockResolvedValueOnce([[{ enabled: false }], 1]);
    await expect(service.setWindow('admin', { enabled: false })).resolves.toEqual({ enabled: false });
  });
});
