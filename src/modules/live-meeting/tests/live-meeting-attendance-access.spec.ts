import { ForbiddenException } from '@nestjs/common';
import { LiveMeetingService } from '../services/live-meeting.service.js';
import { MeetingEntity } from '../../meetings/entities/meeting.entity.js';
import { MeetingParticipantEntity } from '../../meetings/entities/meeting-participant.entity.js';

/** Danh sách điểm danh có tên và e-mail người dự ⇒ chỉ người phụ trách cuộc họp và quản trị được xem. */
describe('LiveMeetingService.getMeetingAttendance — ai được xem', () => {
  const meeting = {
    id: 'm1',
    status: 'in_progress',
    hostId: 'host',
    organizerId: 'organizer',
    secretaryId: 'secretary',
    startTime: new Date('2026-12-25T01:00:00Z'),
  };

  function build(leadRole = false) {
    const qb: Record<string, jest.Mock> = {
      getCount: jest.fn().mockResolvedValue(0),
      getMany: jest.fn().mockResolvedValue([]),
    };
    for (const k of ['withDeleted', 'innerJoinAndSelect', 'leftJoinAndSelect', 'where', 'andWhere', 'orderBy', 'skip', 'take'])
      qb[k] = jest.fn(() => qb);
    const repos = new Map<unknown, unknown>([
      [MeetingEntity, { findOne: jest.fn().mockResolvedValue(meeting) }],
      [MeetingParticipantEntity, { exists: jest.fn().mockResolvedValue(leadRole), createQueryBuilder: () => qb }],
    ]);
    const other = { findOne: jest.fn().mockResolvedValue(null), create: jest.fn((x) => x), save: jest.fn().mockResolvedValue({}) };
    const dataSource = { getRepository: (e: unknown) => repos.get(e) ?? other };
    const service = new LiveMeetingService(
      dataSource as any, {} as any, {} as any, {} as any,
      { get: (_k: string, d: unknown) => d } as any,
      {} as any, {} as any, {} as any, {} as any,
    );
    const searchFace = jest.fn().mockResolvedValue(null);
    (service as any).hgVisionService = { searchFaceFromDataUrl: searchFace };
    const view = (userId: string, canSeeAll = false) =>
      service.getMeetingAttendance('m1', { userId }, {}, {} as any, { canSeeAll });
    const scan = (userId: string, canSeeAll = false) =>
      service.scanMeetingAttendanceWithHgVision('m1', { userId }, {}, { snapshotImageBase64: 'data:image/jpeg;base64,x' }, { canSeeAll });
    return Object.assign(view, { scan, searchFace });
  }

  it('người ngoài và thành viên thường → 403', async () => {
    await expect(build()('nguoi-khac')).rejects.toBeInstanceOf(ForbiddenException);
  });

  it.each(['host', 'organizer', 'secretary'])('%s xem được', async (userId) => {
    await expect(build()(userId)).resolves.toMatchObject({ meetingId: 'm1' });
  });

  it('đồng chủ trì, thư ký theo vai trò thành viên và người có quyền xem mọi cuộc họp → xem được', async () => {
    await expect(build(true)('thu-ky-2')).resolves.toMatchObject({ meetingId: 'm1' });
    await expect(build()('admin', true)).resolves.toMatchObject({ meetingId: 'm1' });
  });

  it('quét ảnh để điểm danh: người ngoài và thành viên thường → 403, chưa gửi ảnh đi nhận diện', async () => {
    const m = build();
    await expect(m.scan('nguoi-khac')).rejects.toBeInstanceOf(ForbiddenException);
    expect(m.searchFace).not.toHaveBeenCalled();
  });

  it('quét ảnh để điểm danh: chủ trì, thư ký và quản trị dùng được', async () => {
    await expect(build().scan('host')).resolves.toMatchObject({ operationSuccess: false });
    await expect(build(true).scan('thu-ky-2')).resolves.toMatchObject({ operationSuccess: false });
    await expect(build().scan('admin', true)).resolves.toMatchObject({ operationSuccess: false });
  });
});
