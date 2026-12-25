import { hostNameSql } from '../../../common/utils/vpdt-host.util.js';
import { filterValues, type FilterSelection } from '../../../common/utils/filter-selection.js';
import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';

export interface AuditLogFilters {
  from?: string;
  to?: string;
  userId?: string;
  actionType?: FilterSelection<string>;
  entityType?: string;
  severity?: FilterSelection<string>;
  search?: string;
  searchActionTypes?: string[];
  searchEntityTypes?: string[];
}

/** Escape ký tự đặc biệt của LIKE để từ khóa được so khớp nguyên văn. */
const escapeLike = (value: string): string => value.replace(/[\\%_]/g, '\\$&');

export interface AuditLogRow {
  id: string;
  created_at: Date;
  user_id: string | null;
  action_type: string;
  entity_type: string;
  entity_id: string | null;
  severity: string;
  user_full_name: string | null;
  // Chỉ có ở findPaginated (list). findAllForExport KHÔNG select cột này.
  user_avatar_url?: string | null;
  ip_address?: string | null;
  reason?: string | null;
}

export interface AuditLogDetailRow extends AuditLogRow {
  user_agent: string | null;
  old_value_json: unknown;
  new_value_json: unknown;
  metadata_json: unknown;
  user_email: string | null;
  user_employee_code: string | null;
  user_department_name: string | null;
  user_role_codes: string[] | null;
}

/** Mã → tên: mỗi bảng một nhánh, tra theo khóa chính. */
const ENTITY_NAMES_SQL = [
  `SELECT id, full_name AS name FROM users`,
  `SELECT id, role_name FROM roles`,
  `SELECT id, permission_name FROM permissions`,
  `SELECT id, department_name FROM departments`,
  `SELECT id, room_name FROM rooms`,
  `SELECT id, zone_name FROM zones`,
  `SELECT id, title FROM meetings`,
  `SELECT id, device_name FROM iot_devices`,
  `SELECT id, group_name FROM camera_groups`,
  `SELECT id, name FROM report_templates`,
  `SELECT id, name FROM report_schedules`,
  `SELECT id, name FROM attendance_kiosks`,
  `SELECT id, display_name FROM person_control_list`,
  `SELECT id, plate_number FROM vehicle_control_list`,
  `SELECT id, plate_number FROM vehicle_registrations`,
  `SELECT id, full_name FROM visitors`,
  `SELECT id, file_name FROM media_files`,
  `SELECT id, title FROM meeting_minutes`,
  `SELECT t.id, v.full_name FROM visitor_visits t JOIN visitors v ON v.id = t.visitor_id`,
  `SELECT t.id, u.full_name FROM face_profiles t JOIN users u ON u.id = t.user_id`,
  `SELECT t.id, u.full_name FROM attendance_records t JOIN users u ON u.id = t.user_id`,
  `SELECT t.id, m.title FROM meeting_requests t JOIN meetings m ON m.id = t.meeting_id`,
  `SELECT t.id, m.title FROM room_bookings t JOIN meetings m ON m.id = t.meeting_id`,
]
  .map((sql) => `${sql} WHERE ${sql.includes(' t ') ? 't.' : ''}id = ANY($1::uuid[])`)
  .join('\nUNION ALL\n');

/** json (không phải jsonb) để giữ thứ tự các trường khi hiển thị. */
const TARGET_FACTS_SQL = `
  SELECT json_build_object('startTime', m.start_time, 'endTime', m.end_time,
           'roomName', COALESCE(r.room_name, m.external_location), 'hostId', ${hostNameSql('h', 'm')},
           'meetingStatus', m.status) AS facts
    FROM meetings m LEFT JOIN rooms r ON r.id = m.room_id LEFT JOIN users h ON h.id = m.host_id
   WHERE m.id = $1::uuid
  UNION ALL
  SELECT json_build_object('email', u.email, 'employeeCode', u.employee_code,
           'departmentName', d.department_name, 'accountStatus', u.account_status)
    FROM users u LEFT JOIN departments d ON d.id = u.department_id WHERE u.id = $1::uuid
  UNION ALL
  SELECT json_build_object('roomCode', room_code, 'building', area_name, 'capacity', capacity,
           'administrativeStatus', administrative_status)
    FROM rooms WHERE id = $1::uuid
  UNION ALL
  SELECT json_build_object('deviceCode', i.device_code, 'deviceType', i.device_type,
           'roomName', r.room_name, 'zoneName', z.zone_name, 'deviceStatus', i.status)
    FROM iot_devices i LEFT JOIN rooms r ON r.id = i.room_id LEFT JOIN zones z ON z.id = i.zone_id
   WHERE i.id = $1::uuid
  UNION ALL
  SELECT json_build_object('code', v.visit_code, 'hostId', u.full_name, 'validFrom', v.valid_from,
           'validTo', v.valid_to, 'checkInTime', v.check_in_at, 'checkOutTime', v.check_out_at, 'status', v.status)
    FROM visitor_visits v LEFT JOIN users u ON u.id = v.host_user_id WHERE v.id = $1::uuid
  UNION ALL
  SELECT json_build_object('meetingId', m.title, 'startTime', m.start_time, 'endTime', m.end_time, 'approvalStatus', q.approval_status)
    FROM meeting_requests q JOIN meetings m ON m.id = q.meeting_id WHERE q.id = $1::uuid
  LIMIT 1`;

/** Một giá trị action_type có trong dữ liệu + số bản ghi tương ứng. */
export interface ActionTypeCountRow {
  action_type: string;
  count: number;
  entity_types?: string[];
}

/**
 * Row giàu field cho GET /users/:userId/audit-logs — trả kèm actor email,
 * ip_address và các JSON payload (new/metadata/old) để service dựng
 * description/status/payload cho FE (be-user-activity-log-requirement.md).
 */
export interface UserAuditLogRow {
  id: string;
  created_at: Date;
  user_id: string | null;
  action_type: string;
  entity_type: string;
  entity_id: string | null;
  severity: string;
  ip_address: string | null;
  new_value_json: Record<string, unknown> | null;
  metadata_json: Record<string, unknown> | null;
  old_value_json: Record<string, unknown> | null;
  user_full_name: string | null;
  user_email: string | null;
}

/**
 * AuditLogQueryRepository — repository ĐỌC dành riêng cho feature view audit logs.
 *
 * KHÔNG sửa và KHÔNG mở rộng AuditLogsService (service GHI dùng chung).
 * Repository này dùng raw SQL parameterized để đảm bảo:
 * - Không nối chuỗi SQL (tránh SQL injection)
 * - LEFT JOIN users để resolve actorName trong 1 query (T015)
 * - COUNT(*) riêng biệt không JOIN/ORDER BY/LIMIT (T016)
 * - ORDER BY al.created_at DESC cố định, không thể thay đổi qua query param
 */
@Injectable()
export class AuditLogQueryRepository {
  constructor(private readonly dataSource: DataSource) {}

  /** Một dòng nhật ký đầy đủ cho màn chi tiết, kèm đơn vị và vai trò của người thực hiện. */
  async findDetail(id: string): Promise<AuditLogDetailRow | null> {
    const [row] = await this.dataSource.query(
      `SELECT al.id, al.created_at, al.user_id, al.action_type, al.entity_type, al.entity_id, al.severity,
              al.ip_address, al.user_agent, al.old_value_json, al.new_value_json, al.metadata_json,
              u.full_name AS user_full_name, u.email AS user_email, u.avatar_url AS user_avatar_url,
              u.employee_code AS user_employee_code, d.department_name AS user_department_name,
              ARRAY(SELECT r.role_code FROM user_roles ur JOIN roles r ON r.id = ur.role_id
                     WHERE ur.user_id = al.user_id AND ur.is_active
                       AND (ur.expired_at IS NULL OR ur.expired_at > now())
                     ORDER BY r.role_code) AS user_role_codes
         FROM audit_logs al
         LEFT JOIN users u ON u.id = al.user_id
         LEFT JOIN departments d ON d.id = u.department_id
        WHERE al.id = $1`,
      [id],
    );
    return row ?? null;
  }

  /** Vài thông tin hiện tại của đối tượng để người đọc nhận ra nó; loại khác thì để trống. */
  async findTargetFacts(id: string): Promise<Record<string, unknown>> {
    const [row] = await this.dataSource.query(TARGET_FACTS_SQL, [id]);
    return row?.facts ?? {};
  }

  /** Tên của các đối tượng có mã trong danh sách (kể cả đã xóa mềm); mã không thuộc bảng nào thì bỏ qua. */
  async findNames(ids: string[]): Promise<Map<string, string>> {
    if (!ids.length) return new Map();
    const rows: Array<{ id: string; name: string | null }> =
      await this.dataSource.query(ENTITY_NAMES_SQL, [ids.slice(0, 300)]);
    return new Map(
      rows
        .filter((r): r is { id: string; name: string } => !!r.name?.trim())
        .map((r) => [r.id, r.name.trim()]),
    );
  }

  /**
   * T015: Truy vấn phân trang audit_logs với LEFT JOIN users.
   *
   * @param filters - object điều kiện AND từ buildFilters()
   * @param page - trang hiện tại (bắt đầu từ 1)
   * @param limit - số bản ghi mỗi trang
   * @returns mảng row kết quả
   */
  async findPaginated(
    filters: AuditLogFilters,
    page: number,
    limit: number,
  ): Promise<AuditLogRow[]> {
    const { sql, params } = this.buildWhereClause(filters);

    const query = `
      SELECT
        al.id,
        al.created_at,
        al.user_id,
        al.action_type,
        al.entity_type,
        al.entity_id,
        al.severity,
        al.ip_address,
        audit_reason.reason,
        u.full_name AS user_full_name,
        u.avatar_url AS user_avatar_url
      FROM audit_logs al
      LEFT JOIN users u ON u.id = al.user_id
      LEFT JOIN LATERAL (
        SELECT btrim(entry.value #>> '{}') AS reason
        FROM (VALUES
          (1, al.metadata_json),
          (2, al.metadata_json->'body'),
          (3, al.metadata_json->'input'),
          (4, al.metadata_json->'details'),
          (5, al.metadata_json->'after'),
          (6, al.new_value_json),
          (7, al.new_value_json->'body'),
          (8, al.new_value_json->'input'),
          (9, al.new_value_json->'details'),
          (10, al.new_value_json->'after')
        ) AS source(priority, payload)
        CROSS JOIN LATERAL jsonb_each(
          CASE WHEN jsonb_typeof(source.payload) = 'object' THEN source.payload ELSE '{}'::jsonb END
        ) AS entry(key, value)
        WHERE entry.key IN (
          'reason', 'changeReason', 'change_reason', 'rejectionReason', 'rejection_reason',
          'rejectReason', 'reject_reason', 'cancelReason', 'cancel_reason',
          'cancellationReason', 'cancellation_reason', 'deleteReason', 'delete_reason',
          'overrideReason', 'override_reason', 'revoked_reason', 'dismiss_reason'
        ) AND jsonb_typeof(entry.value) = 'string' AND btrim(entry.value #>> '{}') <> ''
        ORDER BY source.priority, CASE WHEN entry.key = 'reason' THEN 0 ELSE 1 END, entry.key
        LIMIT 1
      ) audit_reason ON true
      ${sql}
      ORDER BY al.created_at DESC
      LIMIT $${params.length + 1} OFFSET $${params.length + 2}
    `;

    const offset = (page - 1) * limit;
    return this.dataSource.query(query, [...params, limit, offset]);
  }

  /**
   * findAllForExport — dùng cho GET /audit-logs/export (audit-log-export.service.ts).
   *
   * KHÔNG phân trang (không OFFSET) — luôn lấy từ bản ghi mới nhất, cắt ở
   * LIMIT an toàn do caller truyền vào (MAX_EXPORT_ROWS). `filters.from`/
   * `filters.to` là bắt buộc ở tầng DTO (ExportAuditLogsDto) nên caller phải
   * truyền khoảng thời gian, nhưng hàm này không tự ép buộc — chỉ build WHERE
   * y hệt findPaginated/countMatching.
   */
  async findAllForExport(
    filters: AuditLogFilters,
    limit: number,
  ): Promise<AuditLogRow[]> {
    const { sql, params } = this.buildWhereClause(filters);

    const query = `
      SELECT
        al.id,
        al.created_at,
        al.user_id,
        al.action_type,
        al.entity_type,
        al.entity_id,
        al.severity,
        u.full_name AS user_full_name
      FROM audit_logs al
      LEFT JOIN users u ON u.id = al.user_id
      ${sql}
      ORDER BY al.created_at DESC
      LIMIT $${params.length + 1}
    `;

    return this.dataSource.query(query, [...params, limit]);
  }

  /**
   * T016: Đếm tổng bản ghi khớp filter — KHÔNG JOIN/ORDER BY/LIMIT.
   *
   * @param filters - cùng object điều kiện AND với findPaginated
   * @returns total count
   */
  async countMatching(filters: AuditLogFilters): Promise<number> {
    const { sql, params } = this.buildWhereClause(filters);

    const query = `
      SELECT COUNT(*) AS total
      FROM audit_logs al
      ${sql}
    `;

    const result = await this.dataSource.query(query, params);
    return parseInt(result[0]?.total ?? '0', 10);
  }

  /**
   * findDistinctActionTypes — liệt kê tất cả giá trị action_type CÓ THẬT trong
   * bảng audit_logs kèm số lượng bản ghi, sắp xếp theo tần suất giảm dần.
   *
   * Dùng cho GET /audit-logs/action-types để FE dựng dropdown "Loại hành động"
   * từ dữ liệu thật thay vì hard-code — action_type là chuỗi tự do (varchar),
   * không có enum cố định nên đây là nguồn tra cứu chính xác duy nhất.
   */
  async findDistinctActionTypes(): Promise<ActionTypeCountRow[]> {
    const query = `
      SELECT al.action_type, COUNT(*) AS count,
        ARRAY_REMOVE(ARRAY_AGG(DISTINCT al.entity_type ORDER BY al.entity_type), NULL) AS entity_types
      FROM audit_logs al
      GROUP BY al.action_type
      ORDER BY COUNT(*) DESC, al.action_type ASC
    `;
    const rows: Array<{ action_type: string; count: string; entity_types?: string[] }> =
      await this.dataSource.query(query);
    return rows.map((r) => ({
      action_type: r.action_type,
      count: parseInt(r.count ?? '0', 10),
      ...(r.entity_types ? { entity_types: r.entity_types } : {}),
    }));
  }

  /**
   * findUserAuditLogs — nhật ký hoạt động của MỘT user với tư cách ĐỐI TƯỢNG
   * bị tác động (entity_type='users' AND entity_id=userId).
   *
   * Khác findPaginated (lọc theo actor `user_id`). Dùng cho modal "Lịch sử
   * hoạt động" của Business Admin — xem be-user-activity-log-requirement.md.
   * ORDER BY created_at DESC cố định; LEFT JOIN users lấy tên + email actor.
   */
  async findUserAuditLogs(
    targetUserId: string,
    page: number,
    limit: number,
  ): Promise<UserAuditLogRow[]> {
    const offset = (page - 1) * limit;
    const query = `
      SELECT
        al.id,
        al.created_at,
        al.user_id,
        al.action_type,
        al.entity_type,
        al.entity_id,
        al.severity,
        al.ip_address,
        al.new_value_json,
        al.metadata_json,
        al.old_value_json,
        u.full_name AS user_full_name,
        u.email AS user_email
      FROM audit_logs al
      LEFT JOIN users u ON u.id = al.user_id
      WHERE al.entity_type = 'users' AND al.entity_id = $1
      ORDER BY al.created_at DESC
      LIMIT $2 OFFSET $3
    `;
    return this.dataSource.query(query, [targetUserId, limit, offset]);
  }

  /**
   * countUserAuditLogs — đếm tổng log của MỘT user (đối tượng bị tác động).
   * KHÔNG JOIN/ORDER BY/LIMIT.
   */
  async countUserAuditLogs(targetUserId: string): Promise<number> {
    const query = `
      SELECT COUNT(*) AS total
      FROM audit_logs al
      WHERE al.entity_type = 'users' AND al.entity_id = $1
    `;
    const result = await this.dataSource.query(query, [targetUserId]);
    return parseInt(result[0]?.total ?? '0', 10);
  }

  /**
   * Xây dựng mệnh đề WHERE parameterized từ object filters.
   * Bỏ qua field không truyền — tất cả điều kiện kết hợp AND.
   *
   * @param filters - object điều kiện
   * @returns { sql: WHERE clause string | empty, params: positional params }
   */
  private buildWhereClause(filters: AuditLogFilters): {
    sql: string;
    params: unknown[];
  } {
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (filters.from) {
      params.push(filters.from);
      conditions.push(`al.created_at >= $${params.length}`);
    }

    if (filters.to) {
      params.push(filters.to);
      conditions.push(`al.created_at <= $${params.length}`);
    }

    if (filters.userId) {
      params.push(filters.userId);
      conditions.push(`al.user_id = $${params.length}`);
    }

    if (filters.actionType) {
      params.push(filterValues(filters.actionType));
      conditions.push(`al.action_type = ANY($${params.length}::text[])`);
    }

    if (filters.entityType) {
      params.push(filters.entityType);
      conditions.push(`al.entity_type = $${params.length}`);
    }

    if (filters.severity) {
      params.push(filterValues(filters.severity));
      conditions.push(`al.severity = ANY($${params.length}::text[])`);
    }

    if (filters.search) {
      // Subquery thay vì JOIN để countMatching vẫn không cần JOIN users.
      // Dòng user_id NULL hiển thị "Hệ thống" ở FE nên cũng khớp từ khóa đó.
      params.push(`%${escapeLike(filters.search)}%`);
      const p = `$${params.length}`;
      const any: string[] = [
        `al.user_id IN (SELECT su.id FROM users su WHERE unaccent(su.full_name) ILIKE unaccent(${p}) OR su.email ILIKE ${p})`,
        `(al.user_id IS NULL AND unaccent('Hệ thống') ILIKE unaccent(${p}))`,
        `replace(al.action_type, '_', ' ') ILIKE replace(${p}, '_', ' ')`,
        `al.entity_type ILIKE ${p}`,
        `al.ip_address ILIKE ${p}`,
      ];
      if (filters.searchActionTypes?.length) {
        params.push(filters.searchActionTypes);
        any.push(`al.action_type = ANY($${params.length})`);
      }
      if (filters.searchEntityTypes?.length) {
        params.push(filters.searchEntityTypes);
        any.push(`al.entity_type = ANY($${params.length})`);
      }
      conditions.push(`(${any.join(' OR ')})`);
    }

    const sql =
      conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    return { sql, params };
  }
}
