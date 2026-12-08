import type { DataSource } from 'typeorm';
import {
  NotificationChannel,
  NotificationPriority,
  NotificationType,
} from './entities/notification.entity.js';
import type { NotificationsService } from './notifications.service.js';

/** Gửi thông báo in-app cho mọi tài khoản SYSTEM_ADMIN đang hoạt động. Không ném lỗi. */
export async function notifySystemAdmins(
  dataSource: DataSource,
  notifications: NotificationsService,
  n: {
    type: NotificationType;
    subject: string;
    content: string;
    priority?: NotificationPriority;
    payload?: Record<string, unknown>;
  },
): Promise<boolean> {
  try {
    const rows: Array<{ id: string }> = await dataSource.query(
      `SELECT DISTINCT u.id
         FROM users u
         JOIN user_roles ur ON ur.user_id = u.id AND ur.is_active = true
         JOIN roles r ON r.id = ur.role_id
        WHERE r.role_code = 'SYSTEM_ADMIN' AND u.deleted_at IS NULL`,
    );
    if (!rows.length) return false;
    await notifications.createNotification({
      notificationType: n.type,
      channel: NotificationChannel.IN_APP,
      subject: n.subject,
      content: n.content,
      priority: n.priority ?? NotificationPriority.HIGH,
      recipientScope: 'user_list',
      recipientUserIds: rows.map((r) => r.id),
      payloadJson: n.payload,
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Chống báo trùng: chỉ báo khi chuyển từ "ổn" sang "lỗi" (lượt đầu tiên lỗi),
 * lỗi liên tiếp không báo lại; thành công lại thì mở khoá.
 */
export class FailureLatch {
  private failing = false;
  /** true ⇒ nên gửi thông báo lỗi. */
  fail(): boolean {
    if (this.failing) return false;
    this.failing = true;
    return true;
  }
  ok(): void {
    this.failing = false;
  }
}
