import { HttpException, HttpStatus } from '@nestjs/common';

export const MEETING_LIVE_MANAGE = 'meeting.live.manage';

/** Kết quả kiểm tra quyền và số liệu được giữ lại tối đa chừng này. */
export const LIVE_CACHE_MS = 5_000;

const STATUS = {
  LIVE_FORBIDDEN: HttpStatus.FORBIDDEN,
  LIVE_NOT_STARTED: HttpStatus.CONFLICT,
  LIVE_NO_ROOM: HttpStatus.CONFLICT,
  LIVE_PARTNER_NOT_ALLOWED: HttpStatus.BAD_REQUEST,
  LIVE_ENDED: HttpStatus.GONE,
  LIVE_LINK_REVOKED: HttpStatus.GONE,
  LIVE_LINK_INVALID: HttpStatus.NOT_FOUND,
  LIVE_CAMERA_UNAVAILABLE: HttpStatus.SERVICE_UNAVAILABLE,
  LIVE_SESSION_REPLACED: HttpStatus.UNAUTHORIZED,
  LIVE_SESSION_INVALID: HttpStatus.UNAUTHORIZED,
  LIVE_UNLOCK_WRONG: HttpStatus.UNAUTHORIZED,
  LIVE_UNLOCK_BLOCKED: HttpStatus.TOO_MANY_REQUESTS,
  LIVE_PASSWORD_LINK_NOT_CONFIGURED: HttpStatus.SERVICE_UNAVAILABLE,
} as const;

export type LiveErrorCode = keyof typeof STATUS;

export function liveError(
  code: LiveErrorCode,
  message: string,
  details: object = {},
): HttpException {
  return new HttpException(
    { success: false, message, error: { code, details } },
    STATUS[code],
  );
}

/** Khóa Redis: phiên xem đang giữ link, số lần nhập sai (theo link, theo IP). */
export const liveRedisKey = {
  session: (shareId: string) => `meeting-live:share:${shareId}:sid`,
  fail: (shareId: string) => `meeting-live:share:${shareId}:fail`,
  ipFail: (ip: string) => `meeting-live:ip:${ip}:fail`,
};
