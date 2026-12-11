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

  it('mở cửa sổ gửi thông báo tới giảng viên, sinh viên và nhân viên', async () => {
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
      expect.objectContaining({ recipientUserIds: ['teacher', 'student'] }),
    );
  });

  it('Admin xử lý khẩn cấp phải ghi lý do', async () => {
    await expect(
      service.emergencyChange('admin', 'v1', { action: 'delete', reason: ' ' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(registrations.adminSoftDelete).not.toHaveBeenCalled();
  });
});
