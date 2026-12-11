import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { NotificationsService } from '../../notifications/notifications.service.js';
import {
  NotificationChannel,
  NotificationType,
} from '../../notifications/entities/notification.entity.js';
import { VehicleRegistrationService } from './vehicle-registration.service.js';
import {
  VehicleBulkReviewDto,
  VehicleChangeRequestDto,
  VehicleEditWindowDto,
  VehicleReviewDto,
} from '../dto/vehicle-workflow.dto.js';

export interface WindowRow {
  enabled: boolean;
  starts_at: Date | null;
  ends_at: Date | null;
  updated_at: Date;
}

export interface VehicleRow {
  id: string;
  user_id: string | null;
  plate_number: string;
  plate_raw: string;
  full_name?: string;
}

export interface ChangeRow {
  id: string;
  vehicle_id: string;
  user_id: string | null;
  action: 'update' | 'delete' | 'status';
  proposed_plate_raw: string | null;
  proposed_vehicle_type: string | null;
  proposed_note: string | null;
  proposed_status: 'active' | 'disabled' | null;
  status: 'pending' | 'approved' | 'rejected';
}

@Injectable()
export class VehicleApprovalService {
  constructor(
    private readonly db: DataSource,
    private readonly registrations: VehicleRegistrationService,
    private readonly notifications: NotificationsService,
  ) {}

  private rows<T>(sql: string, params?: unknown[]): Promise<T[]> {
    return this.db.query<T[]>(sql, params);
  }

  private txRows<T>(
    manager: EntityManager,
    sql: string,
    params?: unknown[],
  ): Promise<T[]> {
    return manager.query<T[]>(sql, params);
  }

  async getWindow() {
    const rows = await this.rows<WindowRow>(
      'SELECT enabled, starts_at, ends_at, updated_at FROM vehicle_edit_windows WHERE id = 1',
    );
    return rows[0];
  }

  async setWindow(adminId: string, dto: VehicleEditWindowDto) {
    if (
      dto.enabled &&
      (!dto.startsAt ||
        !dto.endsAt ||
        new Date(dto.startsAt) >= new Date(dto.endsAt))
    ) {
      throw new BadRequestException('Cần thời gian bắt đầu và kết thúc hợp lệ');
    }
    const previous = await this.getWindow();
    const rows = await this.rows<WindowRow>(
      `UPDATE vehicle_edit_windows SET enabled=$1, starts_at=$2, ends_at=$3, updated_by=$4, updated_at=now()
       WHERE id=1 RETURNING enabled, starts_at, ends_at, updated_at`,
      [dto.enabled, dto.startsAt ?? null, dto.endsAt ?? null, adminId],
    );
    if (
      dto.enabled &&
      (!previous?.enabled ||
        (previous.starts_at?.getTime() ?? null) !==
          new Date(dto.startsAt!).getTime() ||
        (previous.ends_at?.getTime() ?? null) !==
          new Date(dto.endsAt!).getTime())
    ) {
      const recipients = await this.rows<{ id: string }>(
        `SELECT DISTINCT u.id FROM users u JOIN user_roles ur ON ur.user_id=u.id AND ur.is_active=true
         JOIN roles r ON r.id=ur.role_id WHERE r.role_code IN ('TEACHER','STUDENT','EMPLOYEE')`,
      );
      for (let i = 0; i < recipients.length; i += 500) {
        await this.notifications.createNotification({
          notificationType: NotificationType.VEHICLE_EDIT_WINDOW,
          channel: NotificationChannel.IN_APP,
          subject: 'Mở thời gian chỉnh sửa phương tiện',
          content: `Bạn có thể gửi yêu cầu sửa hoặc xóa xe từ ${dto.startsAt} đến ${dto.endsAt}. Trường hợp gấp, vui lòng liên hệ Admin.`,
          recipientUserIds: recipients.slice(i, i + 500).map((r) => r.id),
          createdBy: adminId,
        });
      }
    }
    return rows[0];
  }

  async requestChange(
    userId: string,
    vehicleId: string,
    dto: VehicleChangeRequestDto,
  ) {
    if (!dto.reason?.trim())
      throw new BadRequestException('Cần ghi lý do chỉnh sửa');
    const roleRows = await this.rows<{ exists: number }>(
      `SELECT 1 FROM user_roles ur JOIN roles r ON r.id=ur.role_id
       WHERE ur.user_id=$1 AND ur.is_active=true AND r.role_code IN ('TEACHER','STUDENT','EMPLOYEE') LIMIT 1`,
      [userId],
    );
    if (!roleRows.length)
      throw new ForbiddenException(
        'Chỉ giảng viên, sinh viên và nhân viên được gửi yêu cầu sửa/xóa',
      );
    const rows = await this.rows<{ id: string }>(
      `SELECT vr.id FROM vehicle_registrations vr CROSS JOIN vehicle_edit_windows w
       WHERE vr.id=$1 AND vr.user_id=$2 AND vr.deleted_at IS NULL AND vr.status IN ('active','disabled')
       AND w.id=1 AND w.enabled=true AND now() BETWEEN w.starts_at AND w.ends_at`,
      [vehicleId, userId],
    );
    if (!rows.length)
      throw new ForbiddenException(
        'Xe không thuộc bạn, chưa được duyệt hoặc đã ngoài thời gian gửi yêu cầu',
      );
    if (dto.action === 'status')
      throw new ForbiddenException(
        'Người dùng không được tự đổi trạng thái xe',
      );
    if (
      dto.action === 'update' &&
      dto.plateRaw === undefined &&
      dto.vehicleType === undefined &&
      dto.note === undefined
    ) {
      throw new BadRequestException('Cần ít nhất một thay đổi');
    }
    try {
      const created = await this.rows<ChangeRow>(
        `INSERT INTO vehicle_change_requests(vehicle_id,user_id,action,proposed_plate_raw,proposed_vehicle_type,proposed_note,reason)
         VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
        [
          vehicleId,
          userId,
          dto.action,
          dto.plateRaw ?? null,
          dto.vehicleType ?? null,
          dto.note ?? null,
          dto.reason.trim(),
        ],
      );
      return created[0];
    } catch (error) {
      if ((error as { code?: string }).code === '23505')
        throw new ConflictException('Xe này đã có yêu cầu đang chờ duyệt');
      throw error;
    }
  }

  async listMine(userId: string) {
    return this.rows<ChangeRow>(
      'SELECT * FROM vehicle_change_requests WHERE user_id=$1 ORDER BY created_at DESC LIMIT 100',
      [userId],
    );
  }

  async listPending() {
    const registrations = await this.rows<VehicleRow>(
      `SELECT vr.id, vr.user_id, vr.plate_raw, vr.vehicle_type, vr.note, vr.created_at, u.full_name
       FROM vehicle_registrations vr LEFT JOIN users u ON u.id=vr.user_id
       WHERE vr.status='pending' AND vr.deleted_at IS NULL ORDER BY vr.created_at ASC LIMIT 500`,
    );
    const changes = await this.rows<ChangeRow>(
      `SELECT cr.*, vr.plate_raw AS current_plate_raw, u.full_name
       FROM vehicle_change_requests cr JOIN vehicle_registrations vr ON vr.id=cr.vehicle_id
       LEFT JOIN users u ON u.id=cr.user_id WHERE cr.status='pending' ORDER BY cr.created_at ASC LIMIT 500`,
    );
    return { registrations, changes };
  }

  /** Từ chối bắt buộc có lý do — lưu để truy vết và gửi cho người dùng. */
  private assertRejectReason(dto: VehicleReviewDto) {
    if (dto.decision === 'rejected' && !dto.comment?.trim())
      throw new BadRequestException('Cần ghi lý do từ chối');
  }

  async reviewRegistration(adminId: string, id: string, dto: VehicleReviewDto) {
    this.assertRejectReason(dto);
    const rows = await this.db.transaction(async (manager) => {
      const changed = await this.txRows<VehicleRow>(
        manager,
        `UPDATE vehicle_registrations SET status=$2, deleted_at=CASE WHEN $2='rejected' THEN now() ELSE deleted_at END, updated_at=now()
         WHERE id=$1 AND status='pending' AND deleted_at IS NULL RETURNING id, plate_number, user_id`,
        [id, dto.decision === 'approved' ? 'active' : 'rejected'],
      );
      if (!changed.length)
        throw new NotFoundException('Không tìm thấy đăng ký chờ duyệt');
      await this.txRows<unknown>(
        manager,
        `INSERT INTO vehicle_review_history(vehicle_id,action,decision,reviewed_by,review_comment) VALUES($1,'register',$2,$3,$4)`,
        [id, dto.decision, adminId, dto.comment?.trim() || null],
      );
      return changed;
    });
    if (dto.decision === 'approved') await this.registrations.resync(id);
    await this.notifyReview(
      rows[0].user_id,
      `Đăng ký xe ${rows[0].plate_number} đã ${dto.decision === 'approved' ? 'được duyệt' : 'bị từ chối'}.${this.reasonSuffix(dto)}`,
    );
    return rows[0];
  }

  async reviewChange(adminId: string, id: string, dto: VehicleReviewDto) {
    this.assertRejectReason(dto);
    const result = await this.db.transaction(async (manager) => {
      const pending = await this.txRows<ChangeRow>(
        manager,
        'SELECT * FROM vehicle_change_requests WHERE id=$1 AND status=$2 FOR UPDATE',
        [id, 'pending'],
      );
      const change = pending[0];
      if (!change)
        throw new NotFoundException('Không tìm thấy yêu cầu chờ duyệt');
      if (dto.decision === 'approved') {
        if (change.action === 'delete')
          await this.registrations.adminSoftDelete(change.vehicle_id);
        else if (change.action === 'status')
          await this.registrations.adminSetStatus(
            change.vehicle_id,
            change.proposed_status!,
          );
        else
          await this.registrations.adminUpdateMetadata(change.vehicle_id, {
            ...(change.proposed_plate_raw !== null
              ? { plateRaw: change.proposed_plate_raw }
              : {}),
            ...(change.proposed_vehicle_type !== null
              ? { vehicleType: change.proposed_vehicle_type }
              : {}),
            ...(change.proposed_note !== null
              ? { note: change.proposed_note }
              : {}),
          });
      }
      const rows = await this.txRows<ChangeRow>(
        manager,
        `UPDATE vehicle_change_requests SET status=$2, reviewed_by=$3, review_comment=$4, reviewed_at=now()
         WHERE id=$1 AND status='pending' RETURNING *`,
        [id, dto.decision, adminId, dto.comment?.trim() || null],
      );
      return rows[0];
    });
    await this.notifyReview(
      result.user_id,
      `Yêu cầu ${result.action === 'delete' ? 'xóa' : 'sửa'} xe đã ${dto.decision === 'approved' ? 'được duyệt' : 'bị từ chối'}.${this.reasonSuffix(dto)}`,
    );
    return result;
  }

  async bulkReview(adminId: string, dto: VehicleBulkReviewDto) {
    this.assertRejectReason(dto);
    const results: Array<{
      id: string;
      success: boolean;
      data?: unknown;
      message?: string;
    }> = [];
    for (const id of [...new Set(dto.ids)]) {
      try {
        const registration = await this.rows<{ id: string }>(
          `SELECT id FROM vehicle_registrations WHERE id=$1 AND status='pending' AND deleted_at IS NULL`,
          [id],
        );
        const data = registration.length
          ? await this.reviewRegistration(adminId, id, dto)
          : await this.reviewChange(adminId, id, dto);
        results.push({ id, success: true, data });
      } catch (error) {
        results.push({
          id,
          success: false,
          message:
            error instanceof Error ? error.message : 'Lỗi không xác định',
        });
      }
    }
    return results;
  }

  async emergencyChange(
    adminId: string,
    vehicleId: string,
    dto: VehicleChangeRequestDto,
  ) {
    if (!dto.reason?.trim())
      throw new BadRequestException('Cần ghi lý do chỉnh sửa');
    if (dto.action === 'status' && !dto.newStatus)
      throw new BadRequestException('Cần trạng thái mới');
    const vehicle = await this.rows<VehicleRow>(
      'SELECT id, user_id FROM vehicle_registrations WHERE id=$1 AND deleted_at IS NULL',
      [vehicleId],
    );
    if (!vehicle.length) throw new NotFoundException('Không tìm thấy xe');
    const created = await this.rows<{ id: string }>(
      `INSERT INTO vehicle_change_requests(vehicle_id,user_id,action,proposed_plate_raw,proposed_vehicle_type,proposed_note,proposed_status,reason)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [
        vehicleId,
        vehicle[0].user_id,
        dto.action,
        dto.plateRaw ?? null,
        dto.vehicleType ?? null,
        dto.note ?? null,
        dto.newStatus ?? null,
        dto.reason.trim(),
      ],
    );
    return this.reviewChange(adminId, created[0].id, {
      decision: 'approved',
      comment: 'Admin xử lý khẩn cấp',
    });
  }

  private reasonSuffix(dto: VehicleReviewDto): string {
    return dto.decision === 'rejected' && dto.comment?.trim()
      ? ` Lý do: ${dto.comment.trim()}`
      : '';
  }

  private async notifyReview(userId: string | null, content: string) {
    if (!userId) return;
    try {
      await this.notifications.createNotification({
        notificationType: NotificationType.VEHICLE_REVIEW_RESULT,
        channel: NotificationChannel.IN_APP,
        subject: 'Kết quả duyệt phương tiện',
        content,
        recipientUserIds: [userId],
      });
    } catch {
      /* Kết quả duyệt đã lưu; lỗi thông báo không đảo ngược quyết định. */
    }
  }
}
