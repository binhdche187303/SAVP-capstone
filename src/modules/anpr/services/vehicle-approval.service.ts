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
import { normalizePlate } from '../utils/normalize-plate.js';
import {
  VehicleBulkReviewDto,
  VehicleChangeRequestDto,
  VehicleEditWindowDto,
  VehicleReviewDto,
} from '../dto/vehicle-workflow.dto.js';

const PLATE_FORMAT_RE = /^[0-9A-Z]+$/;

function isValidNormalizedPlate(plate: string): boolean {
  return (
    PLATE_FORMAT_RE.test(plate) &&
    plate.length >= 6 &&
    plate.length <= 10 &&
    /[A-Z]/.test(plate) &&
    /[0-9]/.test(plate)
  );
}

function normalizeVehicleType(value?: string | null): string | null {
  if (value === undefined || value === null) return null;
  const lower = value.trim().toLowerCase();
  if (!lower) return null;
  return lower === 'motorcycle' ? 'motorbike' : lower;
}

function formatVnDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(d);
}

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
  status?: string;
  vehicle_type?: string | null;
  note?: string | null;
  full_name?: string;
}

export interface RejectedRegistrationRow {
  id: string;
  plate_raw: string;
  plate_number: string;
  vehicle_type: string | null;
  note: string | null;
  created_at: Date;
  reviewed_at: Date | null;
  review_comment: string | null;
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

  /** TypeORM trả UPDATE/DELETE ... RETURNING dạng [các dòng, số dòng]; SELECT/INSERT trả thẳng các dòng. */
  private unwrap<T>(result: unknown): T[] {
    return (
      Array.isArray(result) && Array.isArray(result[0]) ? result[0] : result
    ) as T[];
  }

  private async rows<T>(sql: string, params?: unknown[]): Promise<T[]> {
    return this.unwrap<T>(await this.db.query(sql, params));
  }

  private async txRows<T>(
    manager: EntityManager,
    sql: string,
    params?: unknown[],
  ): Promise<T[]> {
    return this.unwrap<T>(await manager.query(sql, params));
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
        `SELECT DISTINCT u.id
         FROM users u
         JOIN user_roles ur ON ur.user_id = u.id AND ur.is_active = true
         JOIN roles r ON r.id = ur.role_id
         JOIN vehicle_registrations vr ON vr.user_id = u.id
           AND vr.deleted_at IS NULL
           AND vr.status IN ('active', 'disabled')
         WHERE r.role_code IN ('TEACHER','STUDENT','EMPLOYEE','MANAGER','GUARD')`,
      );
      for (let i = 0; i < recipients.length; i += 500) {
        await this.notifications.createNotification({
          notificationType: NotificationType.VEHICLE_EDIT_WINDOW,
          channel: NotificationChannel.IN_APP,
          subject: 'Mở thời gian chỉnh sửa phương tiện',
          content: `Bạn có thể gửi yêu cầu sửa hoặc xóa xe từ ${formatVnDate(dto.startsAt!)} đến ${formatVnDate(dto.endsAt!)}. Trường hợp gấp, vui lòng liên hệ Admin.`,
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
       WHERE ur.user_id=$1 AND ur.is_active=true AND r.role_code IN ('TEACHER','STUDENT','EMPLOYEE','MANAGER','GUARD') LIMIT 1`,
      [userId],
    );
    if (!roleRows.length)
      throw new ForbiddenException(
        'Tài khoản của bạn không thuộc nhóm được tự gửi yêu cầu sửa/xóa phương tiện',
      );
    const rows = await this.rows<{
      id: string;
      plate_raw?: string;
      plate_number?: string;
      vehicle_type?: string | null;
      note?: string | null;
    }>(
      `SELECT vr.id, vr.plate_raw, vr.plate_number, vr.vehicle_type, vr.note
       FROM vehicle_registrations vr CROSS JOIN vehicle_edit_windows w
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
    const trimmedPlate =
      dto.plateRaw !== undefined ? dto.plateRaw.trim() : undefined;
    const normalizedType =
      dto.vehicleType !== undefined
        ? normalizeVehicleType(dto.vehicleType)
        : undefined;
    const normalizedNote = dto.note !== undefined ? dto.note.trim() : undefined;

    if (
      dto.action === 'update' &&
      trimmedPlate === undefined &&
      normalizedType === undefined &&
      normalizedNote === undefined
    ) {
      throw new BadRequestException('Cần ít nhất một thay đổi');
    }

    if (dto.action === 'update' && trimmedPlate !== undefined) {
      const nextPlate = normalizePlate(trimmedPlate);
      if (!isValidNormalizedPlate(nextPlate)) {
        throw new BadRequestException(
          'Biển số không hợp lệ (cần 6–10 ký tự chữ-số, có cả chữ và số).',
        );
      }
    }

    const current = rows[0];
    let proposedPlate: string | null = trimmedPlate ?? null;
    let proposedType: string | null = normalizedType ?? null;
    let proposedNote: string | null = normalizedNote ?? null;

    if (dto.action === 'update' && current.plate_number !== undefined) {
      const plateChanged =
        trimmedPlate !== undefined && trimmedPlate !== (current.plate_raw ?? '');
      const typeChanged =
        normalizedType !== undefined &&
        normalizedType !== normalizeVehicleType(current.vehicle_type);
      const noteChanged =
        normalizedNote !== undefined &&
        normalizedNote !== (current.note ?? '').trim();

      if (!plateChanged && !typeChanged && !noteChanged) {
        throw new BadRequestException(
          'Thông tin mới không có thay đổi nào so với hiện tại',
        );
      }

      proposedPlate = plateChanged ? trimmedPlate! : null;
      proposedType = typeChanged ? normalizedType! : null;
      proposedNote = noteChanged ? normalizedNote! : null;

      if (plateChanged) {
        const nextPlateNumber = normalizePlate(trimmedPlate!);
        if (nextPlateNumber !== current.plate_number) {
          const dup = await this.rows<{ id: string }>(
            `SELECT id FROM vehicle_registrations WHERE plate_number=$1 AND deleted_at IS NULL AND id<>$2 LIMIT 1`,
            [nextPlateNumber, vehicleId],
          );
          if (dup.length) {
            throw new ConflictException('Biển số này đã được đăng ký');
          }
        }
      }
    }

    try {
      const created = await this.rows<ChangeRow>(
        `INSERT INTO vehicle_change_requests(vehicle_id,user_id,action,proposed_plate_raw,proposed_vehicle_type,proposed_note,reason)
         VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
        [
          vehicleId,
          userId,
          dto.action,
          proposedPlate,
          proposedType,
          proposedNote,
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
      `SELECT cr.*, vr.plate_raw AS current_plate_raw, vr.plate_number AS current_plate_number,
              vr.vehicle_type AS current_vehicle_type, vr.note AS current_note
       FROM vehicle_change_requests cr
       LEFT JOIN vehicle_registrations vr ON vr.id = cr.vehicle_id
       WHERE cr.user_id=$1
       ORDER BY cr.created_at DESC
       LIMIT 100`,
      [userId],
    );
  }

  async cancelMyChangeRequest(userId: string, requestId: string) {
    const deleted = await this.rows<{ id: string }>(
      `DELETE FROM vehicle_change_requests
       WHERE id=$1 AND user_id=$2 AND status='pending'
       RETURNING id`,
      [requestId, userId],
    );
    if (!deleted.length) {
      throw new NotFoundException(
        'Không tìm thấy yêu cầu đang chờ duyệt để hủy',
      );
    }
    return { id: deleted[0].id };
  }

  async listMyRejectedRegistrations(userId: string) {
    return this.rows<RejectedRegistrationRow>(
      `SELECT vr.id, vr.plate_raw, vr.plate_number, vr.vehicle_type, vr.note, vr.created_at,
              h.reviewed_at, h.review_comment
       FROM vehicle_registrations vr
       LEFT JOIN LATERAL (
         SELECT reviewed_at, review_comment
         FROM vehicle_review_history
         WHERE vehicle_id = vr.id AND action = 'register' AND decision = 'rejected'
         ORDER BY reviewed_at DESC
         LIMIT 1
       ) h ON true
       WHERE vr.user_id = $1 AND vr.status = 'rejected'
       ORDER BY COALESCE(h.reviewed_at, vr.updated_at) DESC
       LIMIT 50`,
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
      `SELECT cr.*, vr.plate_raw AS current_plate_raw, vr.vehicle_type AS current_vehicle_type,
              vr.note AS current_note, u.full_name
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
        `UPDATE vehicle_registrations SET status=$2::varchar, deleted_at=CASE WHEN $2::varchar='rejected' THEN now() ELSE deleted_at END, updated_at=now()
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
      await this.txRows<unknown>(
        manager,
        `INSERT INTO vehicle_review_history(vehicle_id,action,decision,reviewed_by,review_comment) VALUES($1,$2,$3,$4,$5)`,
        [
          change.vehicle_id,
          change.action,
          dto.decision,
          adminId,
          dto.comment?.trim() || null,
        ],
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
      'SELECT id, user_id, status, plate_raw, plate_number FROM vehicle_registrations WHERE id=$1 AND deleted_at IS NULL',
      [vehicleId],
    );
    if (!vehicle.length) throw new NotFoundException('Không tìm thấy xe');
    if (vehicle[0].status === 'pending') {
      throw new BadRequestException(
        'Xe đang chờ duyệt đăng ký mới, vui lòng duyệt hoặc từ chối ở mục Duyệt yêu cầu',
      );
    }

    const trimmedPlate =
      dto.plateRaw !== undefined ? dto.plateRaw.trim() : undefined;
    const normalizedType =
      dto.vehicleType !== undefined
        ? normalizeVehicleType(dto.vehicleType)
        : undefined;

    // Áp dụng thay đổi TRƯỚC để lỗi validate / trùng biển trả về ngay, không để lại bản ghi pending mồ côi.
    if (dto.action === 'delete') {
      await this.registrations.adminSoftDelete(vehicleId);
    } else if (dto.action === 'status') {
      await this.registrations.adminSetStatus(vehicleId, dto.newStatus!);
    } else {
      await this.registrations.adminUpdateMetadata(vehicleId, {
        ...(trimmedPlate !== undefined ? { plateRaw: trimmedPlate } : {}),
        ...(normalizedType !== undefined
          ? { vehicleType: normalizedType }
          : {}),
        ...(dto.note !== undefined ? { note: dto.note } : {}),
      });
    }

    const saved = await this.db.transaction(async (manager) => {
      // Đóng mọi yêu cầu sửa/xóa đang pending của user trên xe này để không xung đột và không treo yêu cầu cũ.
      await this.txRows<unknown>(
        manager,
        `UPDATE vehicle_change_requests
         SET status='rejected', reviewed_by=$2, review_comment='Đã được Admin xử lý khẩn cấp', reviewed_at=now()
         WHERE vehicle_id=$1 AND status='pending'`,
        [vehicleId, adminId],
      );
      const inserted = await this.txRows<ChangeRow>(
        manager,
        `INSERT INTO vehicle_change_requests(
           vehicle_id,user_id,action,proposed_plate_raw,proposed_vehicle_type,proposed_note,proposed_status,
           reason,status,reviewed_by,review_comment,reviewed_at
         )
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,'approved',$9,'Admin xử lý khẩn cấp',now()) RETURNING *`,
        [
          vehicleId,
          vehicle[0].user_id,
          dto.action,
          trimmedPlate ?? null,
          normalizedType ?? null,
          dto.note ?? null,
          dto.newStatus ?? null,
          dto.reason.trim(),
          adminId,
        ],
      );
      await this.txRows<unknown>(
        manager,
        `INSERT INTO vehicle_review_history(vehicle_id,action,decision,reviewed_by,review_comment) VALUES($1,$2,'approved',$3,$4)`,
        [vehicleId, dto.action, adminId, `Khẩn cấp: ${dto.reason.trim()}`],
      );
      return inserted[0];
    });

    const actionLabel =
      dto.action === 'delete'
        ? 'xóa'
        : dto.action === 'status'
          ? dto.newStatus === 'active'
            ? 'kích hoạt lại'
            : 'tạm dừng'
          : 'cập nhật thông tin';
    await this.notifyReview(
      vehicle[0].user_id,
      `Admin đã ${actionLabel} phương tiện ${vehicle[0].plate_raw || vehicle[0].plate_number || ''}. Lý do: ${dto.reason.trim()}`,
    );
    return saved;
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
