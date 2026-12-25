import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import type {
  AuditDetailChange,
  AuditDetailField,
  AuditDetailRequest,
} from '../utils/audit-log-detail.util.js';

/**
 * AuditLogItemDto — 1 bản ghi audit log trả về cho client.
 *
 * Các thông tin hiển thị trên màn nhật ký quản trị:
 *   Timestamp (createdAt), Actor (actorUserId + actorName),
 *   Action (actionType), Entity (entityType + entityId), Severity và IP nguồn.
 *
 * KHÔNG bao gồm: oldValueJson, newValueJson, metadataJson,
 * userAgent, requestId. IP được trả cho cột Địa chỉ IP trong nhật ký quản trị.
 */
export class AuditLogItemDto {
  @ApiPropertyOptional({ description: 'Lý do thực hiện được ghi trong nhật ký; null nếu không có', nullable: true })
  reason?: string | null;

  @ApiPropertyOptional({ description: 'IP nguồn của thao tác; null nếu không ghi nhận được', nullable: true })
  ipAddress?: string | null;

  @ApiProperty({ description: 'UUID của bản ghi audit log' })
  id: string;

  @ApiProperty({ description: 'Thời điểm ghi log (UTC)' })
  createdAt: Date;

  @ApiPropertyOptional({
    description: 'UUID của người thực hiện; null nếu hệ thống tự động',
    nullable: true,
  })
  actorUserId: string | null;

  @ApiProperty({
    description: 'Tên hiển thị của người thực hiện; "Hệ thống" nếu null',
  })
  actorName: string;

  @ApiPropertyOptional({
    description:
      'URL ảnh đại diện của người thực hiện; null nếu chưa có avatar hoặc là hệ thống. ' +
      'Có mặt ở response list (GET /audit-logs); không áp dụng cho file export.',
    nullable: true,
  })
  actorAvatarUrl?: string | null;

  @ApiProperty({ description: 'Loại hành động (e.g. "meeting.create")' })
  actionType: string;

  @ApiProperty({ description: 'Loại entity bị tác động (e.g. "meeting")' })
  entityType: string;

  @ApiPropertyOptional({
    description: 'UUID của entity bị tác động; null nếu không áp dụng',
    nullable: true,
  })
  entityId: string | null;

  @ApiProperty({
    description: 'Mức độ nghiêm trọng',
    enum: ['info', 'warning', 'error', 'critical'],
  })
  severity: string;
}

/** Chi tiết một dòng nhật ký (GET /audit-logs/:id). */
export class AuditLogDetailDto extends AuditLogItemDto {
  @ApiPropertyOptional({ description: 'Tên đối tượng bị tác động; null nếu không còn hoặc không áp dụng', nullable: true })
  targetName: string | null;

  @ApiPropertyOptional({ nullable: true })
  actorEmail: string | null;

  @ApiPropertyOptional({ nullable: true })
  actorEmployeeCode: string | null;

  @ApiPropertyOptional({ nullable: true })
  actorDepartmentName: string | null;

  @ApiProperty({ type: [String] })
  actorRoleCodes: string[];

  @ApiPropertyOptional({ description: 'Trình duyệt và hệ điều hành, ví dụ "Chrome 126 · Windows"', nullable: true })
  device: string | null;

  @ApiPropertyOptional({ description: 'Yêu cầu đã gọi: method, path, status, error', nullable: true })
  request: AuditDetailRequest | null;

  @ApiProperty({ description: 'Thông tin hiện tại của đối tượng (cuộc họp, phòng, người dùng, thiết bị, lượt khách)' })
  target: AuditDetailField[];

  @ApiProperty({ description: 'Các trường thay đổi: key, before, after' })
  changes: AuditDetailChange[];

  @ApiProperty({ description: 'Thông tin kèm theo: key, value' })
  details: AuditDetailField[];
}

/**
 * AuditLogListResponseDto — wrapper phân trang cho danh sách audit logs.
 */
export class AuditLogListResponseDto {
  @ApiProperty({ type: [AuditLogItemDto] })
  data: AuditLogItemDto[];

  @ApiProperty({
    description: 'Metadata phân trang',
    example: { page: 1, limit: 20, total: 100, totalPages: 5 },
  })
  meta: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

/**
 * AuditActionTypeDto — 1 giá trị action_type có thật trong dữ liệu kèm số lượng.
 * Dùng cho GET /audit-logs/action-types (nguồn dựng dropdown lọc phía FE).
 */
export class AuditActionTypeDto {
  @ApiPropertyOptional({ description: 'Các loại dữ liệu được tác động bởi hành động', type: [String] })
  entityTypes?: string[];

  @ApiProperty({ description: 'Giá trị action_type thật (e.g. "login")' })
  actionType: string;

  @ApiProperty({ description: 'Số bản ghi audit log có action_type này' })
  count: number;
}
