import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { LEADERSHIP_TITLES } from '../../meetings/dto/update-calendar-roles.dto.js';
import { STAFF_ROLE_FILTER } from '../../meetings/services/calendar-roles.service.js';
import { EXEMPTION_CODES, UpdatePenaltyExemptionsDto } from '../dto/update-penalty-exemptions.dto.js';

interface ExemptionRow {
  leadership_title: string | null;
  user_id: string | null;
  rule_codes: string[];
}

/**
 * Miễn trừ điểm chuyên cần theo chức danh Ban Giám hiệu hoặc theo người.
 * Điểm do hàm SQL fn_attendance_rule_points tính (trigger, báo cáo, API VPĐT dùng chung);
 * đổi miễn trừ ⇒ tính lại điểm cả các cuộc họp đã qua, chỉ cho người và loại vi phạm vừa đổi.
 */
@Injectable()
export class PenaltyExemptionsService {
  constructor(private readonly dataSource: DataSource) {}

  async getConfig() {
    const [rows, people]: [ExemptionRow[], Array<Record<string, string | null>>] = await Promise.all([
      this.dataSource.query(
        `SELECT leadership_title, user_id, rule_codes FROM attendance_penalty_exemptions`,
      ),
      this.dataSource.query(
        `SELECT u.id, u.full_name AS "fullName", u.email, d.department_name AS "departmentName",
                u.leadership_title AS "leadershipTitle"
           FROM users u LEFT JOIN departments d ON d.id = u.department_id
          WHERE u.deleted_at IS NULL
            AND (u.id IN (SELECT user_id FROM attendance_penalty_exemptions WHERE user_id IS NOT NULL)
                 OR (u.account_status = 'active' AND (u.leadership_title IS NOT NULL OR ${STAFF_ROLE_FILTER})))
          ORDER BY u.full_name`,
      ),
    ]);
    const codesOfTitle = new Map(rows.map((r) => [r.leadership_title, r.rule_codes]));
    const codesOfUser = new Map(rows.map((r) => [r.user_id, r.rule_codes]));
    return {
      titles: LEADERSHIP_TITLES.map((leadershipTitle) => ({
        leadershipTitle,
        ruleCodes: codesOfTitle.get(leadershipTitle) ?? [],
        members: people.filter((p) => p.leadershipTitle === leadershipTitle).map((p) => p.fullName),
      })),
      users: people
        .filter((p) => codesOfUser.has(p.id))
        .map((p) => ({
          userId: p.id,
          fullName: p.fullName,
          email: p.email,
          departmentName: p.departmentName,
          ruleCodes: codesOfUser.get(p.id) ?? [],
        })),
      staff: people.map(({ id, fullName, email, departmentName }) => ({ id, fullName, email, departmentName })),
    };
  }

  async updateConfig(dto: UpdatePenaltyExemptionsDto, actorId: string) {
    await this.dataSource.transaction(async (m) => {
      const current: ExemptionRow[] = await m.query(
        `SELECT leadership_title, user_id, rule_codes FROM attendance_penalty_exemptions FOR UPDATE`,
      );
      const next: ExemptionRow[] = [
        ...dto.titles.map((t) => ({ leadership_title: t.leadershipTitle, user_id: null, rule_codes: t.ruleCodes })),
        ...dto.users.map((u) => ({ leadership_title: null, user_id: u.userId, rule_codes: u.ruleCodes })),
      ];

      const userIds = dto.users.map((u) => u.userId);
      const found: Array<{ id: string }> = userIds.length
        ? await m.query(`SELECT id FROM users WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL`, [userIds])
        : [];
      if (found.length !== userIds.length) {
        throw new BadRequestException({ message: 'Tài khoản không tồn tại', error: 'USER_NOT_FOUND' });
      }

      await m.query(`DELETE FROM attendance_penalty_exemptions`);
      for (const r of next) {
        await m.query(
          `INSERT INTO attendance_penalty_exemptions (leadership_title, user_id, rule_codes, updated_by)
           VALUES ($1, $2, $3::text[], $4)`,
          [r.leadership_title, r.user_id, r.rule_codes, actorId],
        );
      }

      const keyOf = (r: ExemptionRow) => r.leadership_title ?? r.user_id;
      const before = new Map(current.map((r) => [keyOf(r), r]));
      const after = new Map(next.map((r) => [keyOf(r), r]));
      for (const key of new Set([...before.keys(), ...after.keys()])) {
        const row = (after.get(key) ?? before.get(key))!;
        const changed = EXEMPTION_CODES.filter(
          (c) => !!before.get(key)?.rule_codes.includes(c) !== !!after.get(key)?.rule_codes.includes(c),
        );
        if (!changed.length) continue;
        await m.query(
          `SELECT fn_recalc_attendance_penalty(
                    ARRAY(SELECT id FROM users WHERE leadership_title = $1::varchar OR id = $2::uuid), $3::text[])`,
          [row.leadership_title, row.user_id, changed],
        );
      }
    });
    return this.getConfig();
  }
}
