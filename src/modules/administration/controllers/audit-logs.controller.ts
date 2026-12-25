import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Query,
  Req,
  Res,
  UseGuards,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard.js';
import { PermissionsGuard } from '../../auth/guards/permissions.guard.js';
import { ExportRateLimitGuard } from '../../../common/guards/export-rate-limit.guard.js';
import { RequirePermissions } from '../../auth/decorators/require-permissions.decorator.js';
import { AuditLogQueryService } from '../services/audit-log-query.service.js';
import { AuditLogExportService } from '../services/audit-log-export.service.js';
import { QueryAuditLogsDto } from '../dto/query-audit-logs.dto.js';
import { ExportAuditLogsDto } from '../dto/export-audit-logs.dto.js';
import {
  AuditActionTypeDto,
  AuditLogDetailDto,
  AuditLogListResponseDto,
} from '../dto/audit-log-response.dto.js';

const XLSX_MIME =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/**
 * AuditLogsController — endpoint xem nhật ký kiểm tra hệ thống (UC-AA-11).
 *
 * Route: GET /api/v1/audit-logs
 * Permission: audit.system.read (chỉ SYSTEM_ADMIN — chuyển ngược lại từ
 * BUSINESS_ADMIN theo yêu cầu 2026-08-21, xem migration
 * 20260821000001-MoveAuditSystemReadPermissionBackToSystemAdmin.ts)
 *
 * KHÔNG gọi AuditLogsService.logAction()/logSecurityEvent()/logEntityChange()
 * ở bất kỳ đâu trong controller này (§0.10 spec.md).
 *
 * Read-only tuyệt đối: không có PATCH/PUT/DELETE.
 */
@ApiTags('Audit Logs')
@Controller('audit-logs')
@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequirePermissions('audit.system.read')
@ApiBearerAuth()
export class AuditLogsController {
  constructor(
    private readonly auditLogQueryService: AuditLogQueryService,
    private readonly auditLogExportService: AuditLogExportService,
  ) {}

  /**
   * T009 + T020: GET /api/v1/audit-logs
   * Danh sách phân trang audit logs với bộ lọc tùy chọn.
   */
  @Get()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Xem danh sách nhật ký kiểm tra hệ thống (UC-AA-11)',
    description:
      'Trả về danh sách phân trang audit logs sắp xếp theo created_at DESC. ' +
      'Chỉ SYSTEM_ADMIN mới có quyền truy cập (permission: audit.system.read). ' +
      'Read-only tuyệt đối — không ghi thêm audit log cho hành động xem này.',
  })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Danh sách audit logs phân trang',
    type: AuditLogListResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'VALIDATION_ERROR — tham số không hợp lệ (e.g. from > to)',
  })
  @ApiResponse({ status: 401, description: 'Unauthorized — chưa đăng nhập' })
  @ApiResponse({
    status: 403,
    description: 'PERMISSION_DENIED — thiếu quyền audit.system.read',
  })
  @ApiResponse({
    status: 500,
    description: 'INTERNAL_ERROR — lỗi máy chủ không lường trước',
  })
  async listAuditLogs(
    @Query() query: QueryAuditLogsDto,
  ): Promise<{ success: boolean; data: AuditLogItemType[]; meta: MetaType }> {
    const result = await this.auditLogQueryService.listAuditLogs(query);
    return {
      success: true,
      data: result.data,
      meta: result.meta,
    };
  }

  /**
   * GET /api/v1/audit-logs/action-types
   * Danh sách các giá trị action_type CÓ THẬT trong dữ liệu (kèm số lượng), để FE
   * dựng dropdown lọc "Loại hành động" từ dữ liệu thật thay vì hard-code chuỗi.
   *
   * Bối cảnh: action_type là chuỗi tự do (varchar 80), được ghi với nhiều quy ước
   * khác nhau (`login`, `ACCOUNT_LOCK`, `export_users`, `meeting.create`...) nên
   * không có enum cố định — endpoint này là nguồn tra cứu chính xác duy nhất.
   */
  @Get('action-types')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Danh sách action_type có thật trong nhật ký (dựng dropdown lọc)',
    description:
      'Trả về các giá trị action_type xuất hiện trong bảng audit_logs kèm số ' +
      'bản ghi, sắp xếp theo tần suất giảm dần. Chỉ SYSTEM_ADMIN (permission ' +
      'audit.system.read, kế thừa từ class decorator).',
  })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Danh sách action_type + count',
    type: [AuditActionTypeDto],
  })
  @ApiResponse({ status: 401, description: 'Unauthorized — chưa đăng nhập' })
  @ApiResponse({
    status: 403,
    description: 'PERMISSION_DENIED — thiếu quyền audit.system.read',
  })
  async listActionTypes(): Promise<{
    success: boolean;
    data: AuditActionTypeDto[];
  }> {
    const data = await this.auditLogQueryService.listActionTypes();
    return { success: true, data };
  }

  /**
   * GET /api/v1/audit-logs/export — xuất file XLSX nhật ký kiểm tra hệ thống.
   *
   * Ngoài phạm vi UC-AA-11 gốc (thêm theo yêu cầu trực tiếp 2026-08-11) — xem
   * docblock AuditLogExportService. `from`/`to` bắt buộc (ExportAuditLogsDto),
   * chỉ xuất đúng 5 trường như response list (FR-025) — không JSON chi tiết.
   */
  @Get('export')
  @UseGuards(ExportRateLimitGuard)
  @HttpCode(HttpStatus.OK)
  @UsePipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    }),
  )
  @ApiOperation({
    summary: 'Xuất nhật ký kiểm tra hệ thống ra file Excel',
    description:
      'Render đồng bộ và trả thẳng file XLSX theo filter (from/to bắt buộc, ' +
      'userId/actionType/entityType/severity tùy chọn). Chỉ SYSTEM_ADMIN mới có ' +
      'quyền truy cập (permission: audit.system.read, kế thừa từ class decorator). ' +
      'Giới hạn an toàn 50.000 dòng — nếu bị cắt, file có 1 dòng cảnh báo cuối cùng.',
  })
  @ApiResponse({
    status: HttpStatus.OK,
    description:
      'File XLSX nhật ký kiểm tra hệ thống (trả trực tiếp trong body).',
  })
  @ApiResponse({
    status: 400,
    description: 'VALIDATION_ERROR — thiếu from/to hoặc from > to',
  })
  @ApiResponse({ status: 401, description: 'Unauthorized — chưa đăng nhập' })
  @ApiResponse({
    status: 403,
    description: 'PERMISSION_DENIED — thiếu quyền audit.system.read',
  })
  async exportAuditLogs(
    @Query() query: ExportAuditLogsDto,
    @Req() request: Request,
    @Res() res: Response,
  ): Promise<void> {
    const user = request['user'] as
      | { userId: string; email: string }
      | undefined;

    const { buffer, fileName } =
      await this.auditLogExportService.exportAuditLogsXlsx(
        { userId: user?.userId ?? 'system', email: user?.email ?? '' },
        query,
      );

    res.setHeader('Content-Type', XLSX_MIME);
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.send(buffer);
  }

  /** GET /api/v1/audit-logs/:id — đặt sau các đường dẫn cố định ở trên. */
  @Get(':id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Chi tiết một dòng nhật ký: trước/sau, đối tượng, thiết bị, kết quả' })
  @ApiResponse({ status: HttpStatus.OK, type: AuditLogDetailDto })
  @ApiResponse({ status: 404, description: 'AUDIT_LOG_NOT_FOUND' })
  async getAuditLog(
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<{ success: boolean; data: AuditLogDetailDto }> {
    return { success: true, data: await this.auditLogQueryService.getAuditLogDetail(id) };
  }
}

// Type aliases để tránh import thừa trong return type
type AuditLogItemType = AuditLogListResponseDto['data'][number];
type MetaType = AuditLogListResponseDto['meta'];
