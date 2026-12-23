import type { LiveMeeting } from '../meeting-live.types.js';
import { isCancelled, liveWindow } from './live-window.util.js';

const d = (hm: string) => new Date(`2026-12-23T${hm}:00+07:00`);
const at = (hm: string, over: Partial<LiveMeeting> = {}) =>
  liveWindow(
    {
      status: 'scheduled',
      startTime: d('08:00'),
      endTime: d('09:00'),
      actualStartTime: null,
      actualEndTime: null,
      deletedAt: null,
      ...over,
    },
    d(hm),
  );

describe('liveWindow (họp 08:00–09:00)', () => {
  it.each([
    ['07:59', 'upcoming'],
    ['08:00', 'live'],
    ['08:59', 'live'],
    ['09:00', 'ended'],
  ])('lúc %s là %s', (hm, state) => expect(at(hm)).toBe(state));

  it('không phụ thuộc cron đổi trạng thái: quá giờ mà vẫn in_progress là đã hết', () =>
    expect(at('09:30', { status: 'in_progress' })).toBe('ended'));

  it.each(['cancelled', 'completed'])('status %s là đã hết', (status) =>
    expect(at('08:30', { status })).toBe('ended'),
  );

  it.each(['draft', 'pending_approval'])(
    'status %s chưa phải cuộc họp chính thức nên không mở live',
    (status) => expect(at('08:30', { status })).toBe('ended'),
  );

  it('kết thúc sớm hoặc bị xóa là đã hết', () => {
    expect(at('08:30', { actualEndTime: d('08:20') })).toBe('ended');
    expect(at('08:30', { deletedAt: d('08:10') })).toBe('ended');
  });

  it('bắt đầu sớm thì mở live sớm', () =>
    expect(at('07:55', { actualStartTime: d('07:50') })).toBe('live'));
});

it('phân biệt họp bị hủy với họp đã kết thúc', () => {
  expect(isCancelled({ status: 'cancelled', deletedAt: null })).toBe(true);
  expect(isCancelled({ status: 'scheduled', deletedAt: new Date() })).toBe(
    true,
  );
  expect(isCancelled({ status: 'completed', deletedAt: null })).toBe(false);
});
