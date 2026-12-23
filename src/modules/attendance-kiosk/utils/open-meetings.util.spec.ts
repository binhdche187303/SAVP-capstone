import type { KioskMeeting } from '../attendance-kiosk.types.js';
import { openMeetings } from './open-meetings.util.js';

const at = (hhmmss: string) => new Date(`2026-12-24T${hhmmss}+07:00`);
const meeting = (over: Partial<KioskMeeting> = {}): KioskMeeting => ({
  id: 'a',
  title: 'Họp A',
  hostName: null,
  startTime: at('08:00:00'),
  endTime: at('09:00:00'),
  actualEndTime: null,
  status: 'scheduled',
  attendanceEnabled: true,
  arrived: 0,
  total: 5,
  ...over,
});
const idsAt = (time: string, ...list: KioskMeeting[]) =>
  openMeetings(list, at(time)).map((m) => m.id);

describe('openMeetings', () => {
  it.each([
    ['07:29:00', []],
    ['07:30:00', ['a']],
    ['08:00:00', ['a']],
    ['09:00:00', ['a']],
    ['09:00:01', []],
  ])('lúc %s → %j', (time, expected) => {
    expect(idsAt(time, meeting())).toEqual(expected);
  });

  it('họp xong sớm thì đóng theo giờ xong thật', () => {
    const m = meeting({ actualEndTime: at('08:30:00') });
    expect(idsAt('08:30:00', m)).toEqual(['a']);
    expect(idsAt('08:31:00', m)).toEqual([]);
  });

  it.each([
    { status: 'cancelled' },
    { status: 'completed' },
    { attendanceEnabled: false },
  ])('không nhận điểm danh khi %j', (over) => {
    expect(idsAt('08:10:00', meeting(over))).toEqual([]);
  });

  it('hai cuộc sát giờ: cuộc đang diễn ra đứng trước, dù danh sách đảo thứ tự', () => {
    const b = meeting({
      id: 'b',
      startTime: at('09:00:00'),
      endTime: at('10:00:00'),
    });
    expect(idsAt('08:50:00', b, meeting())).toEqual(['a', 'b']);
  });

  it('đúng giây giao nhau: cuộc mới bắt đầu đứng trước cuộc vừa hết', () => {
    const b = meeting({
      id: 'b',
      startTime: at('09:00:00'),
      endTime: at('10:00:00'),
    });
    expect(idsAt('09:00:00', meeting(), b)).toEqual(['b', 'a']);
  });
});
