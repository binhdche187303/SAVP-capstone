import type {
  AttendeeRow,
  MeetingLiveRepository,
} from '../meeting-live.repository.js';
import type { LiveMeeting } from '../meeting-live.types.js';
import { LiveSummaryService } from './live-summary.service.js';

const d = (hm: string) => new Date(`2026-12-23T${hm}:00+07:00`);
const meeting = (id = 'm1') =>
  ({
    id,
    title: 'Giao ban',
    roomName: 'A107',
    status: 'scheduled',
    startTime: d('08:00'),
    endTime: d('09:00'),
    actualStartTime: null,
    actualEndTime: null,
    deletedAt: null,
  }) as LiveMeeting;

const person = (
  userId: string,
  attendanceStatus: string | null,
  lastDirection: AttendeeRow['lastDirection'] = null,
  meetingId = 'm1',
): AttendeeRow => ({
  meetingId,
  userId,
  fullName: `Tên ${userId}`,
  attendanceStatus,
  checkInTime: attendanceStatus ? d('07:58') : null,
  lastDirection,
});

function setup(rows: AttendeeRow[]) {
  const data = { rows };
  const repo = {
    countArrived: jest.fn(),
    attendees: jest.fn((ids: string[]) =>
      Promise.resolve(data.rows.filter((r) => ids.includes(r.meetingId))),
    ),
  };
  return {
    data,
    repo,
    svc: new LiveSummaryService(repo as unknown as MeetingLiveRepository),
  };
}

describe('LiveSummaryService', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(d('08:30'));
  });
  afterEach(() => jest.useRealTimers());

  it('đã đến gồm đúng giờ, trễ, về sớm; đã rời phòng = đã đến trừ đang có mặt', async () => {
    const s = await setup([
      person('dung-gio', 'present', 'enter'),
      person('tre', 'late', 'enter'),
      person('ve-som', 'left_early', 'leave'),
      person('vang', null),
    ]).svc.get(meeting());
    expect(s).toMatchObject({
      state: 'live',
      title: 'Giao ban',
      roomName: 'A107',
      startTime: d('08:00').toISOString(),
      endTime: d('09:00').toISOString(),
      updatedAt: d('08:30').toISOString(),
      total: 4,
      arrived: 3,
      present: 2,
      left: 1,
    });
    expect(s.people).toEqual([
      expect.objectContaining({ userId: 'dung-gio', status: 'present' }),
      expect.objectContaining({ userId: 'tre', status: 'present' }),
      expect.objectContaining({ userId: 've-som', status: 'left' }),
      {
        userId: 'vang',
        fullName: 'Tên vang',
        status: 'not_arrived',
        checkInTime: null,
      },
    ]);
  });

  it.each([
    ['chỉ điểm danh, không có hướng', 'present', null, 'present'],
    ['ra khỏi phòng', 'present', 'leave', 'left'],
    ['đã ghi về sớm, không quay lại', 'left_early', null, 'left'],
    ['đã ghi về sớm nhưng quay lại', 'left_early', 'enter', 'present'],
    ['chỉ đi ngang, chưa điểm danh', null, 'enter', 'not_arrived'],
  ] as const)('%s', async (_name, status, direction, expected) => {
    const s = await setup([person('a', status, direction)]).svc.get(meeting());
    expect(s.people[0].status).toBe(expected);
  });

  it('ra rồi vào lại: số đã rời tăng rồi giảm về như cũ', async () => {
    const { svc, data } = setup([person('a', 'present', 'enter')]);
    const left: number[] = [];
    for (const dir of ['enter', 'leave', 'enter'] as const) {
      data.rows = [person('a', 'present', dir)];
      left.push((await svc.get(meeting())).left);
      jest.advanceTimersByTime(5_000);
    }
    expect(left).toEqual([0, 1, 0]);
  });

  it('nhiều người xem trong 5 giây chỉ đọc DB một lần; lỗi DB không bị giữ lại', async () => {
    const { svc, repo } = setup([person('a', 'present')]);
    repo.attendees.mockRejectedValueOnce(new Error('db'));
    await expect(svc.get(meeting())).rejects.toThrow('db');
    await Promise.all([svc.get(meeting()), svc.get(meeting())]);
    await svc.get(meeting());
    expect(repo.attendees).toHaveBeenCalledTimes(2);
    jest.advanceTimersByTime(5_000);
    await svc.get(meeting());
    expect(repo.attendees).toHaveBeenCalledTimes(3);
  });

  it('countArrived đếm riêng từng cuộc họp, không đọc bảng sự kiện camera', async () => {
    const { svc, repo } = setup([]);
    repo.countArrived.mockResolvedValue([
      { meetingId: 'm1', arrived: 1, total: 2 },
    ]);
    const out = await svc.countArrived(['m1', 'm3']);
    expect(Object.fromEntries(out)).toEqual({
      m1: { arrived: 1, total: 2 },
      m3: { arrived: 0, total: 0 },
    });
    expect(repo.attendees).not.toHaveBeenCalled();
    await svc.countArrived([]);
    expect(repo.countArrived).toHaveBeenCalledTimes(1);
  });
});
