import {
  EventSubscriber,
  type EntitySubscriberInterface,
  type InsertEvent,
} from 'typeorm';
import {
  currentAuditIp,
  currentAuditUserAgent,
  normalizeAuditIp,
} from '../../../common/utils/audit-request-context.js';
import { AuditLogEntity } from '../entities/audit-log.entity.js';

/**
 * Điền địa chỉ IP và thiết bị của yêu cầu đang chạy cho MỌI nhật ký lưu qua entity mà nơi gọi không truyền IP.
 * Tác vụ nền không có yêu cầu ⇒ để trống.
 */
@EventSubscriber()
export class AuditLogIpSubscriber implements EntitySubscriberInterface<AuditLogEntity> {
  listenTo() {
    return AuditLogEntity;
  }

  beforeInsert(event: InsertEvent<AuditLogEntity>): void {
    if (!event.entity) return;
    event.entity.ipAddress =
      normalizeAuditIp(event.entity.ipAddress) ?? currentAuditIp();
    event.entity.userAgent ||= currentAuditUserAgent();
  }
}
