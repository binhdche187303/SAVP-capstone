import { Injectable } from '@nestjs/common';
import { AuditLogSeverity } from '../../administration/entities/audit-log.entity.js';
import { AuditLogsService } from '../../administration/services/audit-logs.service.js';
import { hashLinkToken } from '../../meeting-live/utils/live-secret.util.js';
import { kioskError } from '../attendance-kiosk.constants.js';
import { AttendanceKioskRepository } from '../attendance-kiosk.repository.js';
import type {
  Kiosk,
  KioskInput,
  KioskListItem,
} from '../attendance-kiosk.types.js';
import { generateKioskCode } from '../utils/kiosk-code.util.js';

/** Quản trị hệ thống tạo máy, sửa, tạo lại link, thu hồi, xóa. */
@Injectable()
export class KioskAdminService {
  constructor(
    private readonly repo: AttendanceKioskRepository,
    private readonly audit: AuditLogsService,
  ) {}

  /** Chuỗi link gốc chỉ có ở phản hồi này, không lưu ở đâu. */
  async create(
    actorId: string,
    input: KioskInput,
  ): Promise<Kiosk & { token: string }> {
    const roomName = await this.requireRoom(input.roomId);
    const token = generateKioskCode();
    const id = await this.repo.insert({
      ...input,
      tokenHash: hashLinkToken(token),
      createdBy: actorId,
    });
    await this.log(actorId, 'created', id, { name: input.name, roomName });
    return { id, name: input.name, roomId: input.roomId, roomName, token };
  }

  async update(actorId: string, id: string, input: KioskInput): Promise<void> {
    const roomName = await this.requireRoom(input.roomId);
    this.requireChanged(await this.repo.update(id, input));
    await this.log(actorId, 'updated', id, { name: input.name, roomName });
  }

  async renew(actorId: string, id: string): Promise<{ token: string }> {
    const token = generateKioskCode();
    this.requireChanged(await this.repo.renew(id, hashLinkToken(token)));
    await this.log(actorId, 'renewed', id);
    return { token };
  }

  async revoke(actorId: string, id: string): Promise<void> {
    this.requireChanged(await this.repo.revoke(id));
    await this.log(actorId, 'revoked', id);
  }

  async remove(actorId: string, id: string): Promise<void> {
    this.requireChanged(await this.repo.remove(id));
    await this.log(actorId, 'deleted', id);
  }

  list(): Promise<KioskListItem[]> {
    return this.repo.list();
  }

  private async requireRoom(roomId: string): Promise<string> {
    const name = await this.repo.roomName(roomId);
    if (!name) {
      throw kioskError(
        'KIOSK_ROOM_NOT_FOUND',
        'Phòng không tồn tại hoặc đã ngừng sử dụng',
      );
    }
    return name;
  }

  private requireChanged(changed: boolean): void {
    if (!changed) {
      throw kioskError(
        'KIOSK_NOT_FOUND',
        'Máy không tồn tại hoặc đã bị thu hồi',
      );
    }
  }

  private log(
    userId: string,
    action: 'created' | 'updated' | 'renewed' | 'revoked' | 'deleted',
    entityId: string,
    metadataJson?: Record<string, unknown>,
  ): Promise<void> {
    return this.audit.logSecurityEvent({
      userId,
      actionType: `attendance_kiosk_${action}`,
      entityType: 'attendance_kiosks',
      entityId,
      severity: AuditLogSeverity.INFO,
      metadataJson,
    });
  }
}
