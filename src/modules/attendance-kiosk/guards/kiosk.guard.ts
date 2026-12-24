import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Logger,
} from '@nestjs/common';
import type { Request } from 'express';
import { hashLinkToken } from '../../meeting-live/utils/live-secret.util.js';
import { kioskError } from '../attendance-kiosk.constants.js';
import { AttendanceKioskRepository } from '../attendance-kiosk.repository.js';
import type { Kiosk } from '../attendance-kiosk.types.js';
import { normalizeKioskCode } from '../utils/kiosk-code.util.js';

export type KioskRequest = Request & { kiosk: Kiosk };

/** `Bearer <mã link>.<khóa máy>`. Mã link 8 ký tự, hoặc 43 ký tự nếu phát trước 24/12/2026. */
const KIOSK_AUTH =
  /^Bearer ([A-Za-z0-9]{8}|[A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{43})$/;

const invalid = () =>
  kioskError(
    'KIOSK_INVALID',
    'Link máy điểm danh không hợp lệ hoặc đã bị thu hồi',
  );

/**
 * Xác thực máy điểm danh. Link gắn với máy đầu tiên mở nó, nên chép link sang máy khác thì
 * không điểm danh được. Không gán request.user: máy không vào được API nội bộ nào khác.
 */
@Injectable()
export class KioskGuard implements CanActivate {
  private readonly logger = new Logger(KioskGuard.name);

  constructor(private readonly repo: AttendanceKioskRepository) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<KioskRequest>();
    const match = KIOSK_AUTH.exec(request.headers.authorization ?? '');
    if (!match) throw invalid();
    const tokenHash = hashLinkToken(normalizeKioskCode(match[1]));
    const deviceHash = hashLinkToken(match[2]);

    let found = await this.repo.findByTokenHash(tokenHash);
    if (found && !found.deviceHash) {
      if (await this.repo.pairDevice(found.id, deviceHash)) {
        found.deviceHash = deviceHash;
      } else {
        found = await this.repo.findByTokenHash(tokenHash);
      }
    }
    if (!found) throw invalid();
    if (found.deviceHash !== deviceHash) {
      throw kioskError(
        'KIOSK_OTHER_DEVICE',
        'Link này đã dùng cho máy khác. Hãy nhờ quản trị hệ thống tạo lại link',
      );
    }

    const { id, name, roomId, roomName } = found;
    request.kiosk = { id, name, roomId, roomName };
    void this.repo
      .touch(id)
      .catch((e: Error) =>
        this.logger.warn(`Không ghi được giờ hoạt động của máy: ${e.message}`),
      );
    return true;
  }
}
