import { HttpException, HttpStatus } from '@nestjs/common';

export const ATTENDANCE_KIOSK_MANAGE = 'attendance.kiosk.manage';

/** Nhận điểm danh trước giờ họp bao lâu. Riêng cho máy, không đổi mức của camera. */
export const KIOSK_EARLY_MINUTES = 30;
export const KIOSK_MAX_SCANS_PER_MINUTE = 40;
export const DEFAULT_KIOSK_MIN_MATCH_SCORE = 0.6;
/** media_files.related_entity_type của ảnh lúc quét; tự xóa theo snapshot_retention_days. */
export const KIOSK_PHOTO_ENTITY = 'attendance_kiosk_scan';

const STATUS = {
  KIOSK_INVALID: HttpStatus.UNAUTHORIZED,
  KIOSK_OTHER_DEVICE: HttpStatus.FORBIDDEN,
  KIOSK_BUSY: HttpStatus.TOO_MANY_REQUESTS,
  KIOSK_RECOGNITION_DOWN: HttpStatus.SERVICE_UNAVAILABLE,
  KIOSK_NOT_FOUND: HttpStatus.NOT_FOUND,
  KIOSK_ROOM_NOT_FOUND: HttpStatus.BAD_REQUEST,
} as const;

export type KioskErrorCode = keyof typeof STATUS;

export function kioskError(
  code: KioskErrorCode,
  message: string,
): HttpException {
  return new HttpException(
    { success: false, message, error: { code, details: {} } },
    STATUS[code],
  );
}
