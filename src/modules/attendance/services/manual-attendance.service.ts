import {
  Injectable,
  Logger,
  NotFoundException,
  ForbiddenException,
  ConflictException,
  BadRequestException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { ConfigService } from '@nestjs/config';
import { In, IsNull, Not, Repository } from 'typeorm';
import {
  MeetingEntity,
  MeetingStatus,
} from '../../../modules/meetings/entities/meeting.entity.js';
import {
  MeetingParticipantEntity,
  ParticipantRole,
  InvitationStatus,
} from '../../../modules/meetings/entities/meeting-participant.entity.js';
import {
  AttendanceRecordEntity,
  AttendanceRecordStatus,
  AttendanceSource,
  CheckInMethod,
} from '../entities/attendance-record.entity.js';
import { AuditLogsService } from '../../../modules/administration/services/audit-logs.service.js';
import {
  ATTENDANCE_MANAGE_ANY,
} from '../constants/attendance-permissions.constant.js';
import { AuthzReadRepository } from '../../../modules/auth/repositories/authz-read.repository.js';
import { computeLateFlags } from '../utils/compute-late-flags.util.js';
import {
  getAttendanceEarlyLeaveMinutes,
  getAttendanceLateGraceMinutes,
} from '../utils/get-late-grace-minutes.util.js';
import {
  ManualAttendanceResponseDto,
  toManualAttendanceResponse,
} from '../dto/manual-attendance-response.dto.js';
import { CreateManualAttendanceDto } from '../dto/create-manual-attendance.dto.js';
import {
  type ManualAttendanceStatus,
  UpdateAttendanceStatusDto,
} from '../dto/update-attendance-status.dto.js';
import { UpdateAttendanceProfileDto } from '../dto/update-attendance-profile.dto.js';
import { InvalidateAttendanceDto } from '../dto/invalidate-attendance.dto.js';

/** Role codes (UPPERCASE — đúng seed thật, plan §4.5) cho ownership-bypass. */

const AUDIT_ENTITY_TYPE = 'attendance_records';

/**
 * ManualAttendanceService (UC-B21) — phần GHI điểm danh thủ công.
 * Mirror data-access của read-side (`attendance.service.ts`): TypeORM `@InjectRepository`,
 * ném lỗi `new <Http>Exception({ message, error: 'CODE' })`. KHÔNG sửa read-side/cột entity.
 */

/** Host/Thư ký được sửa điểm danh tới 24 giờ sau giờ kết thúc cuộc họp. */
const ATTENDANCE_EDIT_WINDOW_MS = 24 * 60 * 60 * 1000;
@Injectable()
export class ManualAttendanceService {
  private readonly logger = new Logger(ManualAttendanceService.name);

  constructor(
    @InjectRepository(MeetingEntity)
    private readonly meetingRepo: Repository<MeetingEntity>,
    @InjectRepository(MeetingParticipantEntity)
    private readonly participantRepo: Repository<MeetingParticipantEntity>,
    @InjectRepository(AttendanceRecordEntity)
    private readonly attendanceRecordRepo: Repository<AttendanceRecordEntity>,
    private readonly auditLogs: AuditLogsService,
    private readonly authzRead: AuthzReadRepository,
    private readonly configService: ConfigService,
  ) {}

  // ===== Endpoint #1: tạo bản ghi thủ công =====
  async createManual(
    meetingId: string,
    dto: CreateManualAttendanceDto,
    actorUserId: string,
  ): Promise<ManualAttendanceResponseDto> {
    const meeting = await this.loadMeetingAndGate(meetingId);
    await this.assertHostOrAdmin(meeting, actorUserId);

    // user phải là internal participant (invitation_status ≠ declined) — 422.
    const participant = await this.participantRepo.findOne({
      where: {
        meetingId,
        userId: dto.userId,
        invitationStatus: Not(InvitationStatus.DECLINED),
      },
    });
    if (!participant) {
      throw new UnprocessableEntityException({
        message: 'User is not a participant of this meeting',
        error: 'USER_NOT_PARTICIPANT',
      });
    }

    // pre-check trùng (meetingId,userId) mọi nguồn — 409 (FR-002). Bản ghi đã hủy không tính.
    const existing = await this.attendanceRecordRepo.findOne({
      where: {
        meetingId,
        userId: dto.userId,
        attendanceStatus: Not(AttendanceRecordStatus.INVALIDATED),
      },
    });
    if (existing) {
      throw new ConflictException({
        message:
          'Attendance record already exists for this user in this meeting',
        error: 'ATTENDANCE_RECORD_EXISTS',
      });
    }

    if (dto.attendanceStatus) {
      this.assertLeftEarlyNote(dto.attendanceStatus, dto.note);
    }

    const now = new Date();
    const checkInTime = dto.checkInTime ? new Date(dto.checkInTime) : now;
    // Cùng nguồn ân hạn với FaceAttendanceService (camera) — xem
    // get-late-grace-minutes.util.ts, tránh 2 luồng tính isLate lệch nhau.
    const graceMinutes = await getAttendanceLateGraceMinutes(
      this.attendanceRecordRepo.manager,
      this.configService,
    );
    const flags = computeLateFlags(
      checkInTime,
      meeting.startTime,
      null,
      meeting.endTime,
      graceMinutes,
    );

    const record = this.attendanceRecordRepo.create({
      meetingId,
      userId: dto.userId,
      participantId: participant.id,
      checkInMethod: CheckInMethod.MANUAL,
      attendanceSource: AttendanceSource.MANUAL,
      checkInTime,
      checkOutTime: null,
      isLate: flags.isLate,
      lateMinutes: flags.lateMinutes,
      leftEarly: flags.leftEarly,
      attendanceStatus: this.deriveStatus(flags),
      isPresent: true,
      verifiedBy: actorUserId,
      verifiedAt: now,
      note: dto.note ?? null,
    });
    if (dto.attendanceStatus) {
      // Giờ bấm nút không phải giờ đến: chỉ giữ giờ vào khi người ghi nhập, còn lại lấy giờ bắt đầu.
      if (!dto.checkInTime) {
        record.checkInTime = null;
        record.isLate = false;
        record.lateMinutes = 0;
      }
      this.applyStatus(record, dto.attendanceStatus, meeting.startTime);
    }
    const saved = await this.attendanceRecordRepo.save(record);

    await this.writeAudit({
      userId: actorUserId,
      actionType: 'create_manual_attendance',
      entityType: AUDIT_ENTITY_TYPE,
      entityId: saved.id,
      metadataJson: {
        meetingId,
        userId: dto.userId,
        recordId: saved.id,
        actorUserId,
        source: 'manual',
        checkInTime: saved.checkInTime?.toISOString() ?? null,
        attendanceStatus: saved.attendanceStatus,
      },
    });

    return toManualAttendanceResponse(saved);
  }

  // ===== Endpoint #2: cập nhật trạng thái =====
  async updateStatus(
    meetingId: string,
    recordId: string,
    dto: UpdateAttendanceStatusDto,
    actorUserId: string,
  ): Promise<ManualAttendanceResponseDto> {
    const meeting = await this.loadMeetingAndGate(meetingId);
    await this.assertHostOrAdmin(meeting, actorUserId);

    // Defensive (FR-005): không cho đặt invalidated qua endpoint này.
    if (
      (dto.attendanceStatus as string) ===
      (AttendanceRecordStatus.INVALIDATED as string)
    ) {
      throw new BadRequestException({
        message:
          'Cannot set status to invalidated here; use the invalidate endpoint',
        error: 'INVALID_STATUS',
      });
    }

    // Về sớm do chủ trì/thư ký ghi tay: bắt buộc ghi chú (quy định điểm danh dòng 4).
    const reason = dto.reason?.trim() ?? '';
    this.assertLeftEarlyNote(dto.attendanceStatus, reason);

    const record = await this.loadRecord(meetingId, recordId);
    this.assertNotInvalidated(record);
    const fromStatus = record.attendanceStatus;
    this.markEditedBy(record, actorUserId);
    if (reason) record.note = reason;
    this.applyStatus(record, dto.attendanceStatus, meeting.startTime);
    if (dto.violationRuleCode !== undefined) {
      record.violationRuleCode = await this.resolveViolationRuleCode(
        dto.violationRuleCode,
      );
    }
    const saved = await this.attendanceRecordRepo.save(record);

    await this.writeAudit({
      userId: actorUserId,
      actionType: 'update_attendance_status',
      entityType: AUDIT_ENTITY_TYPE,
      entityId: saved.id,
      metadataJson: {
        recordId: saved.id,
        meetingId,
        fromStatus,
        toStatus: saved.attendanceStatus,
        reason: dto.reason ?? null,
        actorUserId,
      },
    });

    return toManualAttendanceResponse(saved);
  }

  // ===== Endpoint #3: chỉnh hồ sơ (check-in/out/note) =====
  async updateProfile(
    meetingId: string,
    recordId: string,
    dto: UpdateAttendanceProfileDto,
    actorUserId: string,
  ): Promise<ManualAttendanceResponseDto> {
    const meeting = await this.loadMeetingAndGate(meetingId);
    await this.assertHostOrAdmin(meeting, actorUserId);

    const record = await this.loadRecord(meetingId, recordId);
    this.assertNotInvalidated(record);
    this.markEditedBy(record, actorUserId);

    const newCheckIn = dto.checkInTime
      ? new Date(dto.checkInTime)
      : record.checkInTime;
    const newCheckOut = dto.checkOutTime
      ? new Date(dto.checkOutTime)
      : record.checkOutTime;

    if (
      newCheckIn &&
      newCheckOut &&
      newCheckOut.getTime() < newCheckIn.getTime()
    ) {
      throw new UnprocessableEntityException({
        message: 'checkOutTime cannot be earlier than checkInTime',
        error: 'INVALID_TIME_RANGE',
      });
    }

    const changedFields: string[] = [];
    if (dto.checkInTime !== undefined) {
      record.checkInTime = newCheckIn;
      changedFields.push('checkInTime');
    }
    if (dto.checkOutTime !== undefined) {
      record.checkOutTime = newCheckOut;
      changedFields.push('checkOutTime');
    }
    if (dto.note !== undefined) {
      record.note = dto.note;
      changedFields.push('note');
    }

    // Tính lại flags nhưng KHÔNG đổi attendanceStatus (§1.4-9 — desync chủ ý).
    if (newCheckIn) {
      const graceMinutes = await getAttendanceLateGraceMinutes(
        this.attendanceRecordRepo.manager,
        this.configService,
      );
      const earlyLeaveMinutes = await getAttendanceEarlyLeaveMinutes(
        this.attendanceRecordRepo.manager,
      );
      const flags = computeLateFlags(
        newCheckIn,
        meeting.startTime,
        newCheckOut,
        meeting.endTime,
        graceMinutes,
        earlyLeaveMinutes,
      );
      record.isLate = flags.isLate;
      record.lateMinutes = flags.lateMinutes;
      record.leftEarly = flags.leftEarly;
    } else {
      record.leftEarly =
        newCheckOut !== null &&
        meeting.endTime !== null &&
        newCheckOut.getTime() < meeting.endTime.getTime();
    }

    const saved = await this.attendanceRecordRepo.save(record);

    await this.writeAudit({
      userId: actorUserId,
      actionType: 'update_attendance_record',
      entityType: AUDIT_ENTITY_TYPE,
      entityId: saved.id,
      metadataJson: {
        recordId: saved.id,
        meetingId,
        changedFields,
        reason: null,
        actorUserId,
      },
    });

    return toManualAttendanceResponse(saved);
  }

  // ===== Endpoint #4: vô hiệu hóa (thứ tự nghiêm ngặt — plan §4.4) =====
  async invalidate(
    meetingId: string,
    recordId: string,
    dto: InvalidateAttendanceDto,
    actorUserId: string,
  ): Promise<ManualAttendanceResponseDto> {
    // (1) load record (+meeting) → 404.
    const record = await this.loadRecord(meetingId, recordId);
    const meeting = await this.meetingRepo.findOne({
      where: { id: meetingId, deletedAt: IsNull() },
    });
    if (!meeting) {
      throw new NotFoundException({
        message: 'Meeting not found',
        error: 'MEETING_NOT_FOUND',
      });
    }

    // (2) gate trạng thái-meeting → 409.
    this.assertMeetingOpen(meeting);

    // (3) Chủ tọa / Thư ký / Admin → 403 (cùng quyền với tạo & sửa điểm danh thủ công).
    await this.assertHostOrAdmin(meeting, actorUserId);

    // (4) thiếu reason → 400.
    if (!dto.reason || dto.reason.trim().length === 0) {
      throw new BadRequestException({
        message: 'reason is required to invalidate an attendance record',
        error: 'REASON_REQUIRED',
      });
    }

    // (5) đã INVALIDATED → 409.
    this.assertNotInvalidated(record);

    // (6) Bỏ phần ghi tay: camera đã nhận ra người này thì về kết quả camera, không thì INVALIDATED (giữ row).
    const previousStatus = record.attendanceStatus;
    const previousSource = record.attendanceSource;
    const restoredFromCamera = await this.restoreCameraResult(record, meeting);
    if (!restoredFromCamera)
      record.attendanceStatus = AttendanceRecordStatus.INVALIDATED;
    const saved = await this.attendanceRecordRepo.save(record);

    await this.writeAudit({
      userId: actorUserId,
      actionType: 'invalidate_attendance',
      entityType: AUDIT_ENTITY_TYPE,
      entityId: saved.id,
      metadataJson: {
        recordId: saved.id,
        meetingId,
        previousStatus,
        attendanceSource: previousSource,
        restoredFromCamera,
        reason: dto.reason,
        actorUserId,
      },
    });

    return toManualAttendanceResponse(saved);
  }

  // ===== Helpers =====

  private assertNotInvalidated(record: AttendanceRecordEntity): void {
    if (record.attendanceStatus === AttendanceRecordStatus.INVALIDATED) {
      throw new ConflictException({
        message: 'Kết quả điểm danh này đã được hủy trước đó.',
        error: 'ALREADY_INVALIDATED',
      });
    }
  }

  /** `verified_by` khác null = đã có người ghi/sửa tay; camera và máy điểm danh không ghi đè nữa. */
  private markEditedBy(record: AttendanceRecordEntity, actorId: string): void {
    record.verifiedBy = actorId;
    record.verifiedAt = new Date();
  }

  /**
   * Trả bản ghi đã bị ghi/sửa tay về đúng kết quả camera, tính từ lần thấy đầu tiên.
   * false: không có phần ghi tay, camera chưa thấy, hoặc kết quả camera của người này đã bị hủy trước đó.
   */
  private async restoreCameraResult(
    record: AttendanceRecordEntity,
    meeting: MeetingEntity,
  ): Promise<boolean> {
    const seenAt = record.firstDetectedAt;
    if (!record.verifiedBy || !seenAt) return false;
    const rejected = await this.attendanceRecordRepo.findOne({
      where: {
        meetingId: record.meetingId,
        userId: record.userId,
        attendanceStatus: AttendanceRecordStatus.INVALIDATED,
        attendanceSource: Not(AttendanceSource.MANUAL),
      },
    });
    if (rejected) return false;

    const manager = this.attendanceRecordRepo.manager;
    const flags = computeLateFlags(
      seenAt,
      meeting.startTime,
      record.checkOutTime,
      meeting.endTime,
      await getAttendanceLateGraceMinutes(manager, this.configService),
      await getAttendanceEarlyLeaveMinutes(manager),
    );
    if (record.attendanceSource === AttendanceSource.MANUAL) {
      record.attendanceSource = AttendanceSource.CAMERA;
      record.checkInMethod = CheckInMethod.DOOR_CAMERA;
    }
    record.checkInTime = seenAt;
    record.isPresent = true;
    record.isLate = flags.isLate;
    // Làm tròn như luồng camera để ra đúng số phút cũ.
    record.lateMinutes = flags.isLate
      ? Math.round((seenAt.getTime() - meeting.startTime.getTime()) / 60_000)
      : 0;
    record.leftEarly = flags.leftEarly;
    record.attendanceStatus = this.deriveStatus(flags);
    record.violationRuleCode = null;
    record.note = null;
    record.verifiedBy = null;
    record.verifiedAt = null;
    return true;
  }

  private assertLeftEarlyNote(
    status: ManualAttendanceStatus,
    note: string | undefined,
  ): void {
    if (status === 'left_early' && !note?.trim()) {
      throw new BadRequestException({
        message: 'Vui lòng nhập ghi chú khi ghi nhận Về sớm',
        error: 'NOTE_REQUIRED',
      });
    }
  }

  /**
   * Trạng thái chọn tay là kết luận cuối: các cờ đi muộn / về sớm phải khớp theo, vì báo cáo
   * đếm cả `is_late`, `left_early`. Có dự họp mà thiếu giờ vào thì lấy giờ bắt đầu.
   */
  private applyStatus(
    record: AttendanceRecordEntity,
    status: ManualAttendanceStatus,
    startTime: Date,
  ): void {
    record.attendanceStatus = status as AttendanceRecordStatus;
    if (status === 'pending_review') return;
    record.isPresent = status !== 'absent';
    record.leftEarly = status === 'left_early';
    if (status !== 'left_early') record.isLate = status === 'late';
    if (status !== 'absent') record.checkInTime ??= startTime;
    if (!record.isLate) record.lateMinutes = 0;
    else if (!record.lateMinutes && record.checkInTime) {
      const late = record.checkInTime.getTime() - startTime.getTime();
      record.lateMinutes = Math.max(0, Math.ceil(late / 60_000));
    }
  }

  /** Load meeting (404) + meeting-status gate (409). Mirror read-side validateAndGetMeeting. */
  /** Hình thức thư ký chọn tay phải tồn tại + đang bật; null/'' = bỏ chọn (suy từ trạng thái). */
  private async resolveViolationRuleCode(
    code: string | null,
  ): Promise<string | null> {
    if (!code) return null;
    const rows: Array<{ rule_code: string }> =
      await this.attendanceRecordRepo.manager.query(
        `SELECT rule_code FROM attendance_violation_rules WHERE rule_code = $1 AND is_active = true LIMIT 1`,
        [code],
      );
    if (!rows.length) {
      throw new BadRequestException({
        message: 'Hình thức vi phạm không tồn tại hoặc đã tắt',
        error: 'INVALID_VIOLATION_RULE',
      });
    }
    return rows[0].rule_code;
  }

  private async loadMeetingAndGate(meetingId: string): Promise<MeetingEntity> {
    const meeting = await this.meetingRepo.findOne({
      where: { id: meetingId, deletedAt: IsNull() },
    });
    if (!meeting) {
      throw new NotFoundException({
        message: 'Meeting not found',
        error: 'MEETING_NOT_FOUND',
      });
    }
    if (meeting.attendanceEnabled === false) {
      throw new BadRequestException({
        message: 'Cuộc họp này không bật điểm danh',
        error: 'ATTENDANCE_DISABLED',
      });
    }
    this.assertMeetingOpen(meeting);
    return meeting;
  }

  /**
   * Gate trạng thái meeting → 409 ATTENDANCE_NOT_OPEN_YET.
   *
   * [2026-08-22] BỎ điều kiện `now < meeting.startTime`. Điểm danh thủ công
   * TRƯỚC giờ họp là hợp lệ (Host mở phòng sớm, chốt danh sách trước) — và
   * computeLateFlags() vốn đã tính đúng: checkInTime <= startTime ⇒
   * isLate=false, lateMinutes=0 ⇒ deriveStatus() trả "có mặt đúng giờ".
   * KHÔNG đụng tới luồng điểm danh khuôn mặt/IoT: FaceAttendanceService có
   * cửa sổ thời gian riêng (POST_GRACE_MINUTES / DEFAULT_LATE_GRACE_MINUTES)
   * và không gọi hàm này.
   */
  private assertMeetingOpen(meeting: MeetingEntity): void {
    const allowed: MeetingStatus[] = [
      MeetingStatus.SCHEDULED,
      MeetingStatus.IN_PROGRESS,
      MeetingStatus.COMPLETED,
    ];
    if (!allowed.includes(meeting.status)) {
      throw new ConflictException({
        message: 'Meeting is not in a state that allows manual attendance',
        error: 'ATTENDANCE_NOT_OPEN_YET',
      });
    }
  }

  /**
   * Ownership-check (§4.5): quyền attendance.manage.any thì qua; else phải là Host hoặc Thư ký
   * của meeting. Host/Thư ký chỉ sửa được tới 24 giờ sau giờ kết thúc (409 ATTENDANCE_LOCKED).
   */
  private async assertHostOrAdmin(
    meeting: MeetingEntity,
    actorUserId: string,
  ): Promise<void> {
    const { permissions } =
      await this.authzRead.getEffectiveRolesAndPermissions(actorUserId);
    if (permissions.includes(ATTENDANCE_MANAGE_ANY)) {
      return;
    }
    const lockAt = new Date(meeting.endTime).getTime() + ATTENDANCE_EDIT_WINDOW_MS;
    if (Date.now() > lockAt) {
      throw new ConflictException({
        message: 'Đã quá 24 giờ sau khi cuộc họp kết thúc, không thể sửa điểm danh',
        error: 'ATTENDANCE_LOCKED',
      });
    }
    // Lịch VPĐT không ghi host_id: chủ trì là người đứng tên (organizer).
    if ((meeting.hostId ?? meeting.organizerId) === actorUserId) {
      return;
    }
    if (meeting.secretaryId && meeting.secretaryId === actorUserId) {
      return;
    }
    // Chủ trì / thư ký ghi theo vai trò trong danh sách dự (cuộc họp có thể có nhiều thư ký).
    const hostParticipant = await this.participantRepo.findOne({
      where: {
        meetingId: meeting.id,
        userId: actorUserId,
        participantRole: In([ParticipantRole.HOST, ParticipantRole.NOTE_TAKER]),
        invitationStatus: Not(InvitationStatus.DECLINED),
      },
    });
    if (hostParticipant) {
      return;
    }
    throw new ForbiddenException({
      message:
        'You do not have permission to manage attendance for this meeting',
      error: 'PERMISSION_DENIED',
    });
  }

  /** Load attendance record theo (recordId, meetingId) → 404 ATTENDANCE_RECORD_NOT_FOUND. */
  private async loadRecord(
    meetingId: string,
    recordId: string,
  ): Promise<AttendanceRecordEntity> {
    const record = await this.attendanceRecordRepo.findOne({
      where: { id: recordId, meetingId },
    });
    if (!record) {
      throw new NotFoundException({
        message: 'Attendance record not found',
        error: 'ATTENDANCE_RECORD_NOT_FOUND',
      });
    }
    return record;
  }

  /** Suy attendanceStatus khi tạo: left_early > late > present (spec §5.3). */
  private deriveStatus(flags: {
    isLate: boolean;
    leftEarly: boolean;
  }): AttendanceRecordStatus {
    if (flags.leftEarly) return AttendanceRecordStatus.LEFT_EARLY;
    if (flags.isLate) return AttendanceRecordStatus.LATE;
    return AttendanceRecordStatus.PRESENT;
  }

  /** Audit non-blocking (AC-012): lỗi audit chỉ log internal, KHÔNG fail request. */
  private async writeAudit(
    dto: Parameters<AuditLogsService['logAction']>[0],
  ): Promise<void> {
    try {
      await this.auditLogs.logAction(dto);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(
        `[ManualAttendance] audit write failed (non-blocking): ${message}`,
      );
    }
  }
}
