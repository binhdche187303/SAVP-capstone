import { Injectable, Logger } from '@nestjs/common';
import { MeetingLiveRepository } from '../meeting-live.repository.js';
import type { LiveAccess, LiveViewer } from '../meeting-live.types.js';

const TOUCH_INTERVAL_MS = 30_000;

/** Nhật ký ai đã xem live, từ lúc nào tới lúc nào. */
@Injectable()
export class LiveViewLogService {
  private readonly logger = new Logger(LiveViewLogService.name);
  private readonly touched = new Map<string, number>();

  constructor(private readonly repo: MeetingLiveRepository) {}

  /** Gọi mỗi lần trang live hỏi số liệu; không bao giờ ném lỗi. */
  async touch(
    access: LiveAccess,
    viewer: LiveViewer,
    ip?: string,
    userAgent?: string,
  ): Promise<void> {
    const now = Date.now();
    for (const [key, at] of this.touched) {
      if (now - at >= TOUCH_INTERVAL_MS) this.touched.delete(key);
    }
    const userId = viewer.kind === 'user' ? viewer.userId : null;
    const key = [access.meeting.id, access.shareId, userId, ip].join('|');
    if (this.touched.has(key)) return;
    this.touched.set(key, now);
    try {
      await this.repo.touchView({
        meetingId: access.meeting.id,
        shareId: access.shareId,
        userId,
        ip: ip?.slice(0, 64) ?? null,
        userAgent: userAgent?.slice(0, 300) ?? null,
      });
    } catch (e) {
      this.logger.warn(`Không ghi được nhật ký xem live: ${String(e)}`);
    }
  }
}
