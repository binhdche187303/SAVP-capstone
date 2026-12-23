import type { MeetingLiveRepository } from '../meeting-live.repository.js';
import type { LiveAccess, LiveViewer } from '../meeting-live.types.js';
import { LiveViewLogService } from './live-view-log.service.js';

const access = (shareId: string | null) =>
  ({ meeting: { id: 'm1' }, shareId }) as LiveAccess;
const user: LiveViewer = { kind: 'user', userId: 'u1' };

describe('LiveViewLogService', () => {
  const touchView = jest.fn();
  let svc: LiveViewLogService;
  beforeEach(() => {
    jest.useFakeTimers();
    touchView.mockReset().mockResolvedValue(undefined);
    svc = new LiveViewLogService({
      touchView,
    } as unknown as MeetingLiveRepository);
  });
  afterEach(() => jest.useRealTimers());

  it('ghi người xem, tối đa 30 giây một lần', async () => {
    await svc.touch(access(null), user, '1.1.1.1', 'x'.repeat(500));
    await svc.touch(access(null), user, '1.1.1.1');
    expect(touchView).toHaveBeenCalledTimes(1);
    expect(touchView).toHaveBeenCalledWith({
      meetingId: 'm1',
      shareId: null,
      userId: 'u1',
      ip: '1.1.1.1',
      userAgent: 'x'.repeat(300),
    });
    jest.advanceTimersByTime(30_000);
    await svc.touch(access(null), user, '1.1.1.1');
    expect(touchView).toHaveBeenCalledTimes(2);
  });

  it('người xem bằng link không có tài khoản', async () => {
    await svc.touch(access('s1'), {
      kind: 'link',
      shareId: 's1',
      sessionId: 'x',
    });
    expect(touchView).toHaveBeenCalledWith(
      expect.objectContaining({ shareId: 's1', userId: null, ip: null }),
    );
  });

  it('lỗi ghi nhật ký không làm hỏng việc xem', async () => {
    touchView.mockRejectedValue(new Error('db'));
    await expect(svc.touch(access(null), user)).resolves.toBeUndefined();
  });
});
