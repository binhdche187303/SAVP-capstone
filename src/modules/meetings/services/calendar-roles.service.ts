import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { UpdateCalendarRolesDto } from '../dto/update-calendar-roles.dto.js';

export const SCHOOL_APPROVER_DEPT_KEY = 'meeting.school_approver_department_id';

/**
 * Chỉ cán bộ (EMPLOYEE / MANAGER / TEACHER) mới làm chủ trì, văn thư, lãnh đạo được.
 * Trước đây 2 danh sách dưới lấy MỌI tài khoản (cả ~25.000 sinh viên) → 6–7MB và lộ email SV.
 */
const STAFF_ROLE_FILTER = `EXISTS (SELECT 1 FROM user_roles sr JOIN roles srr ON srr.id = sr.role_id
                       WHERE sr.user_id = u.id AND sr.is_active
                         AND (sr.expired_at IS NULL OR sr.expired_at > now())
                         AND srr.role_code IN ('EMPLOYEE', 'MANAGER', 'TEACHER'))`;

/**
 * Lịch tuần UEL — vai trò lịch gán trên tài khoản:
 * văn thư đơn vị (users.is_unit_clerk), Ban Giám hiệu (users.leadership_title),
 * đơn vị duyệt lịch cấp trường (system_configs).
 */
@Injectable()
export class CalendarRolesService {
  constructor(private readonly dataSource: DataSource) {}

  async getConfig() {
    const [cfg] = await this.dataSource.query(
      `SELECT config_value FROM system_configs WHERE config_key = $1`,
      [SCHOOL_APPROVER_DEPT_KEY],
    );
    const departments = await this.dataSource.query(
      `SELECT id, department_code AS "departmentCode", department_name AS "departmentName"
         FROM departments WHERE deleted_at IS NULL ORDER BY department_code`,
    );
    const users = await this.dataSource.query(
      `SELECT u.id, u.full_name AS "fullName", u.email, u.position_title AS "positionTitle",
              u.department_id AS "departmentId", d.department_name AS "departmentName",
              u.is_unit_clerk AS "isUnitClerk", u.leadership_title AS "leadershipTitle",
              u.leadership_title_source AS "leadershipTitleSource"
         FROM users u LEFT JOIN departments d ON d.id = u.department_id
        WHERE u.deleted_at IS NULL AND u.account_status = 'active'
          AND (${STAFF_ROLE_FILTER} OR u.is_unit_clerk OR u.leadership_title IS NOT NULL)
        ORDER BY u.full_name`,
    );
    return {
      schoolApproverDepartmentId: cfg?.config_value || null,
      departments,
      users,
    };
  }

  /**
   * Dữ liệu cho form đặt lịch: người đặt có phải văn thư, danh sách BGH (chủ trì lịch lãnh đạo
   * trường) và người duyệt của lịch đơn vị / lịch cấp trường. Logic người duyệt khớp
   * MeetingsService.resolveCalendarApproverIds.
   */
  async getBookingContext(userId: string) {
    const [me] = await this.dataSource.query(
      `SELECT department_id, is_unit_clerk FROM users WHERE id = $1`,
      [userId],
    );
    const [cfg] = await this.dataSource.query(
      `SELECT config_value FROM system_configs WHERE config_key = $1`,
      [SCHOOL_APPROVER_DEPT_KEY],
    );
    const leaders = await this.dataSource.query(
      `SELECT id, full_name AS "fullName", leadership_title AS "leadershipTitle"
         FROM users WHERE leadership_title IS NOT NULL AND deleted_at IS NULL AND account_status = 'active'
        ORDER BY CASE leadership_title WHEN 'HIEU_TRUONG' THEN 1 WHEN 'BI_THU' THEN 2
                 WHEN 'PHO_HIEU_TRUONG' THEN 3 ELSE 4 END, full_name`,
    );
    const approversOf = async (departmentId: string | null) => {
      if (!departmentId) return { departmentId: null, departmentName: null, approvers: [] };
      const [dept] = await this.dataSource.query(
        `SELECT department_name FROM departments WHERE id = $1`,
        [departmentId],
      );
      const approvers = await this.dataSource.query(
        `SELECT u.id, u.full_name AS "fullName", u.is_unit_clerk AS "isUnitClerk"
           FROM users u
          WHERE u.department_id = $1 AND u.deleted_at IS NULL AND u.account_status = 'active'
            AND (u.is_unit_clerk OR EXISTS (
                  SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id
                   WHERE ur.user_id = u.id AND ur.is_active
                     AND (ur.expired_at IS NULL OR ur.expired_at > now())
                     AND r.role_code = 'MANAGER'))
          ORDER BY u.is_unit_clerk, u.full_name`,
        [departmentId],
      );
      return { departmentId, departmentName: dept?.department_name ?? null, approvers };
    };
    // Danh sách chọn Chủ trì: lịch đơn vị lọc theo departmentId, hoạt động khác cấp trường dùng toàn bộ.
    const staff = await this.dataSource.query(
      `SELECT u.id, u.full_name AS "fullName", u.email, u.department_id AS "departmentId",
              d.department_name AS "departmentName",
              EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id
                       WHERE ur.user_id = u.id AND ur.is_active
                         AND (ur.expired_at IS NULL OR ur.expired_at > now())
                         AND r.role_code = 'MANAGER') AS "isManager"
         FROM users u LEFT JOIN departments d ON d.id = u.department_id
        WHERE u.deleted_at IS NULL AND u.account_status = 'active'
          AND ${STAFF_ROLE_FILTER}
        ORDER BY u.full_name`,
    );
    return {
      isUnitClerk: !!me?.is_unit_clerk && !!me?.department_id,
      leaders,
      staff,
      unit: await approversOf(me?.department_id ?? null),
      school: await approversOf(cfg?.config_value || null),
    };
  }

  async updateConfig(dto: UpdateCalendarRolesDto, actorId: string) {
    await this.dataSource.transaction(async (m) => {
      const deptId = dto.schoolApproverDepartmentId || null;
      const [dept] = deptId
        ? await m.query(`SELECT id FROM departments WHERE id = $1 AND deleted_at IS NULL`, [deptId])
        : [{ id: null }];
      if (!dept) {
        throw new BadRequestException({
          message: 'Đơn vị duyệt lịch cấp trường không tồn tại',
          error: 'DEPARTMENT_NOT_FOUND',
        });
      }
      const clerkIds = [...new Set(dto.clerkUserIds)];
      const [noDept] = await m.query(
        `SELECT full_name FROM users WHERE id = ANY($1) AND department_id IS NULL LIMIT 1`,
        [clerkIds],
      );
      if (noDept) {
        throw new BadRequestException({
          message: `${noDept.full_name} chưa thuộc đơn vị nào, không thể làm văn thư`,
          error: 'CLERK_WITHOUT_DEPARTMENT',
        });
      }

      if (deptId) {
        await m.query(
          `UPDATE system_configs SET config_value = $2, version_no = version_no + 1, updated_by = $3, updated_at = NOW()
            WHERE config_key = $1`,
          [SCHOOL_APPROVER_DEPT_KEY, deptId, actorId],
        );
      }
      await m.query(
        `UPDATE users SET is_unit_clerk = (id = ANY($1)), updated_at = NOW()
          WHERE is_unit_clerk <> (id = ANY($1))`,
        [clerkIds],
      );
      const prevLeaders: { id: string; leadership_title: string }[] = await m.query(
        `SELECT id, leadership_title FROM users WHERE leadership_title IS NOT NULL`,
      );
      // Chỉ người đổi chức danh (thêm / đổi / gỡ) mới thành 'manual' — đồng bộ UEL không ghi đè;
      // người giữ nguyên giữ nguồn cũ (vd 'uel_api' tiếp tục theo chuc_vu).
      const nextTitle = new Map(dto.leaders.map((l) => [l.userId, l.leadershipTitle]));
      const prevTitle = new Map(prevLeaders.map((p) => [p.id, p.leadership_title]));
      const principalIds: string[] = [];
      for (const id of new Set([...prevTitle.keys(), ...nextTitle.keys()])) {
        const next = nextTitle.get(id) ?? null;
        if ((prevTitle.get(id) ?? null) === next) continue;
        await m.query(
          `UPDATE users SET leadership_title = $2, leadership_title_source = 'manual', updated_at = NOW()
            WHERE id = $1`,
          [id, next],
        );
        if (next === 'HIEU_TRUONG' || prevTitle.get(id) === 'HIEU_TRUONG') principalIds.push(id);
      }
      // Trigger fn_attendance_penalty xét leadership_title ⇒ tính lại điểm khi đổi Hiệu trưởng.
      if (principalIds.length) {
        await m.query(
          `UPDATE attendance_records SET penalty_points = NULL WHERE user_id = ANY($1)`,
          [principalIds],
        );
      }
      for (const l of dto.leaders) {
        // BGH dùng role MANAGER (giao diện quản lý, vẫn dự họp); FE hiện nhãn "Ban Giám hiệu".
        await m.query(
          `INSERT INTO user_roles (user_id, role_id, assigned_at, is_active)
           SELECT $1, r.id, NOW(), true FROM roles r WHERE r.role_code = 'MANAGER'
              AND NOT EXISTS (SELECT 1 FROM user_roles x WHERE x.user_id = $1 AND x.role_id = r.id)`,
          [l.userId],
        );
        await m.query(
          `UPDATE user_roles ur SET is_active = (r.role_code = 'MANAGER')
             FROM roles r
            WHERE ur.role_id = r.id AND ur.user_id = $1 AND r.role_code IN ('MANAGER', 'EMPLOYEE')`,
          [l.userId],
        );
      }

      // Bị gỡ khỏi BGH ⇒ gỡ MANAGER do hệ thống gán (trừ khi vẫn là trưởng đơn vị),
      // bật lại EMPLOYEE nếu không còn role nào — tránh kẹt ở màn quản lý.
      const keep = new Set(dto.leaders.map((l) => l.userId));
      for (const { id } of prevLeaders) {
        if (keep.has(id)) continue;
        await m.query(
          `UPDATE user_roles ur SET is_active = false, expired_at = NOW()
             FROM roles r
            WHERE ur.role_id = r.id AND r.role_code = 'MANAGER' AND ur.user_id = $1
              AND ur.is_active AND ur.assigned_by IS NULL
              AND NOT EXISTS (SELECT 1 FROM departments d
                               WHERE d.manager_user_id = $1 AND d.deleted_at IS NULL)`,
          [id],
        );
        await m.query(
          `UPDATE user_roles ur SET is_active = true, expired_at = NULL
             FROM roles r
            WHERE ur.role_id = r.id AND r.role_code = 'EMPLOYEE' AND ur.user_id = $1
              AND NOT ur.is_active
              AND NOT EXISTS (SELECT 1 FROM user_roles x WHERE x.user_id = $1 AND x.is_active)`,
          [id],
        );
      }
    });
    return this.getConfig();
  }
}
