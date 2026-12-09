import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RedisService } from '../redis/redis.service.js';

/** Danh tính của 1 kết nối WebSocket, như EventsGateway đã xác thực. */
export type CcuSocketIdentity =
  | { type: 'employee'; userId: string }
  | { type: 'guest'; externalParticipantId: string }
  | null;

export interface CcuPoint {
  /** ISO time của lần lấy mẫu. */
  t: string;
  /** Số kết nối WebSocket đang mở (1 người mở 2 tab = 2). */
  wsConnections: number;
  /** Số nhân viên khác nhau đang mở kết nối WebSocket. */
  wsUsers: number;
  /** Số khách ngoài (guest) đang mở kết nối WebSocket. */
  wsGuests: number;
  /** Số nhân viên khác nhau có gọi API trong cửa sổ `activeWindowSeconds`. */
  activeUsers: number;
}

export interface CcuPeak {
  value: number;
  at: string | null;
}

export interface CcuSnapshot extends CcuPoint {
  activeWindowSeconds: number;
  /** Đỉnh trong ngày (theo giờ server), lưu ở Redis nên không mất khi restart. */
  peakToday: {
    date: string;
    wsUsers: CcuPeak;
    activeUsers: CcuPeak;
  };
}

const ACTIVE_ZSET = 'ccu:http:active';
const PEAK_KEY = (date: string): string => `ccu:peak:${date}`;
const HISTORY_KEY = (date: string): string => `ccu:history:${date}`;
const HISTORY_TTL_SECONDS = 8 * 24 * 3600;
/** Mỗi user chỉ ghi Redis tối đa 1 lần / khoảng này, để không thêm tải cho mọi request. */
const HTTP_TOUCH_THROTTLE_MS = 30_000;

/**
 * CcuService — đếm số người dùng đồng thời (CCU).
 *
 * Hai thước đo, vì app không giữ kết nối với mọi trang:
 * - WebSocket: FE mở socket ngay khi đăng nhập (NotificationBell ở header), nên
 *   `wsUsers` ≈ số nhân viên đang mở app. Đếm trong bộ nhớ (BE chạy 1 instance).
 * - HTTP: `activeUsers` = số nhân viên khác nhau có gọi API trong 5 phút gần nhất
 *   (Redis sorted set, điểm = thời điểm gọi gần nhất).
 *
 * Mỗi `CCU_SAMPLE_INTERVAL_SECONDS` lấy 1 mẫu: ghi log `[CCU] ...`, cập nhật đỉnh
 * trong ngày và lưu chuỗi mẫu vào Redis (giữ 8 ngày) để xuất số liệu cho báo cáo.
 *
 * Mọi lỗi Redis đều bị nuốt: đo đếm không bao giờ được làm hỏng request thật.
 */
@Injectable()
export class CcuService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(CcuService.name);
  private readonly sockets = new Map<string, string>();
  private readonly lastTouch = new Map<string, number>();
  private timer: NodeJS.Timeout | null = null;

  private readonly enabled: boolean;
  private readonly activeWindowSeconds: number;
  private readonly sampleIntervalSeconds: number;

  constructor(
    private readonly redisService: RedisService,
    configService: ConfigService,
  ) {
    this.enabled = configService.get<boolean>('CCU_METRICS_ENABLED', true);
    this.activeWindowSeconds = Number(
      configService.get<number>('CCU_ACTIVE_WINDOW_SECONDS', 300),
    );
    this.sampleIntervalSeconds = Number(
      configService.get<number>('CCU_SAMPLE_INTERVAL_SECONDS', 60),
    );
  }

  onModuleInit(): void {
    if (!this.enabled || this.sampleIntervalSeconds <= 0) return;
    this.timer = setInterval(() => {
      void this.sample();
    }, this.sampleIntervalSeconds * 1000);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  // ─── Ghi nhận ────────────────────────────────────────────────────────────

  trackSocketConnect(socketId: string, identity: CcuSocketIdentity): void {
    if (!this.enabled) return;
    let subject = 'anon';
    if (identity?.type === 'employee') subject = `u:${identity.userId}`;
    else if (identity?.type === 'guest')
      subject = `g:${identity.externalParticipantId}`;
    this.sockets.set(socketId, subject);
  }

  trackSocketDisconnect(socketId: string): void {
    this.sockets.delete(socketId);
  }

  /** Gọi cho mỗi request đã xác thực. Không chờ Redis, không ném lỗi. */
  recordHttpActivity(userId: string, now = Date.now()): void {
    if (!this.enabled || !userId) return;
    const last = this.lastTouch.get(userId);
    if (last !== undefined && now - last < HTTP_TOUCH_THROTTLE_MS) return;
    this.lastTouch.set(userId, now);
    this.redisService
      .getClient()
      .zadd(ACTIVE_ZSET, now, userId)
      .catch((err: unknown) => {
        this.logger.debug(`zadd failed: ${String(err)}`);
      });
  }

  // ─── Đọc ─────────────────────────────────────────────────────────────────

  async getSnapshot(now = Date.now()): Promise<CcuSnapshot> {
    const point = await this.currentPoint(now);
    const date = this.dateKey(now);
    const peakToday = await this.readPeak(date);
    return {
      ...point,
      activeWindowSeconds: this.activeWindowSeconds,
      peakToday: { date, ...peakToday },
    };
  }

  /** Chuỗi mẫu của 1 ngày (YYYY-MM-DD), theo thứ tự thời gian. */
  async getHistory(date: string): Promise<CcuPoint[]> {
    try {
      const raw = await this.redisService
        .getClient()
        .lrange(HISTORY_KEY(date), 0, -1);
      return raw.map((r) => JSON.parse(r) as CcuPoint);
    } catch (err) {
      this.logger.warn(`Không đọc được lịch sử CCU ${date}: ${String(err)}`);
      return [];
    }
  }

  // ─── Lấy mẫu định kỳ ─────────────────────────────────────────────────────

  async sample(now = Date.now()): Promise<CcuPoint> {
    const point = await this.currentPoint(now);
    const date = this.dateKey(now);
    try {
      const client = this.redisService.getClient();
      await client.rpush(HISTORY_KEY(date), JSON.stringify(point));
      await client.expire(HISTORY_KEY(date), HISTORY_TTL_SECONDS);
      const peak = await this.readPeak(date);
      const updates: Record<string, string> = {};
      if (point.wsUsers > peak.wsUsers.value) {
        updates['wsUsers'] = String(point.wsUsers);
        updates['wsUsersAt'] = point.t;
      }
      if (point.activeUsers > peak.activeUsers.value) {
        updates['activeUsers'] = String(point.activeUsers);
        updates['activeUsersAt'] = point.t;
      }
      if (Object.keys(updates).length > 0) {
        await client.hset(PEAK_KEY(date), updates);
        await client.expire(PEAK_KEY(date), HISTORY_TTL_SECONDS);
      }
    } catch (err) {
      this.logger.debug(`Lưu mẫu CCU thất bại: ${String(err)}`);
    }
    // Dọn bộ nhớ throttle cho user đã rời đi lâu.
    const cutoff = now - this.activeWindowSeconds * 1000;
    for (const [userId, at] of this.lastTouch) {
      if (at < cutoff) this.lastTouch.delete(userId);
    }
    this.logger.log(
      `[CCU] ws_connections=${point.wsConnections} ws_users=${point.wsUsers} ` +
        `ws_guests=${point.wsGuests} active_users_${this.activeWindowSeconds}s=${point.activeUsers}`,
    );
    return point;
  }

  // ─── Nội bộ ──────────────────────────────────────────────────────────────

  private async currentPoint(now: number): Promise<CcuPoint> {
    const users = new Set<string>();
    const guests = new Set<string>();
    for (const subject of this.sockets.values()) {
      if (subject.startsWith('u:')) users.add(subject);
      else if (subject.startsWith('g:')) guests.add(subject);
    }
    return {
      t: new Date(now).toISOString(),
      wsConnections: this.sockets.size,
      wsUsers: users.size,
      wsGuests: guests.size,
      activeUsers: await this.countActiveUsers(now),
    };
  }

  private async countActiveUsers(now: number): Promise<number> {
    try {
      const client = this.redisService.getClient();
      const cutoff = now - this.activeWindowSeconds * 1000;
      await client.zremrangebyscore(ACTIVE_ZSET, '-inf', `(${cutoff}`);
      return await client.zcard(ACTIVE_ZSET);
    } catch (err) {
      this.logger.debug(`Đếm active users thất bại: ${String(err)}`);
      return 0;
    }
  }

  private async readPeak(
    date: string,
  ): Promise<{ wsUsers: CcuPeak; activeUsers: CcuPeak }> {
    let h: Record<string, string> = {};
    try {
      h = await this.redisService.getClient().hgetall(PEAK_KEY(date));
    } catch (err) {
      this.logger.debug(`Đọc đỉnh CCU thất bại: ${String(err)}`);
    }
    return {
      wsUsers: { value: Number(h['wsUsers'] ?? 0), at: h['wsUsersAt'] ?? null },
      activeUsers: {
        value: Number(h['activeUsers'] ?? 0),
        at: h['activeUsersAt'] ?? null,
      },
    };
  }

  /** Ngày theo giờ local của server (TZ trong docker-compose = Asia/Ho_Chi_Minh). */
  private dateKey(now: number): string {
    const d = new Date(now);
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${d.getFullYear()}-${mm}-${dd}`;
  }
}
