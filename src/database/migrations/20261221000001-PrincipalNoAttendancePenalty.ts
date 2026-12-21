import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Hiệu trưởng (users.leadership_title = 'HIEU_TRUONG') không bị trừ điểm chuyên cần cuộc họp.
 * fn_attendance_penalty trả 0 điểm cho hiệu trưởng; tính lại các bản ghi đã có.
 */
export class PrincipalNoAttendancePenalty20261221000001 implements MigrationInterface {
  name = 'PrincipalNoAttendancePenalty20261221000001';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE OR REPLACE FUNCTION fn_attendance_penalty() RETURNS trigger AS $$
      DECLARE
        main_code text;
        pts integer;
        early integer;
      BEGIN
        IF TG_OP = 'UPDATE'
           AND NEW.attendance_status IS NOT DISTINCT FROM OLD.attendance_status
           AND NEW.left_early IS NOT DISTINCT FROM OLD.left_early
           AND NEW.violation_rule_code IS NOT DISTINCT FROM OLD.violation_rule_code
           AND NEW.penalty_points IS NOT NULL THEN
          RETURN NEW;
        END IF;

        -- Lý do vắng/trễ/về sớm đã được chủ trì/thư ký duyệt ⇒ EXCUSED (0 điểm).
        IF EXISTS (SELECT 1 FROM meeting_participants mp
                    WHERE mp.meeting_id = NEW.meeting_id AND mp.user_id = NEW.user_id
                      AND mp.excuse_status = 'approved') THEN
          main_code := 'EXCUSED';
        ELSE
        main_code := COALESCE(NEW.violation_rule_code, CASE NEW.attendance_status
          WHEN 'present' THEN 'PRESENT' WHEN 'late' THEN 'LATE'
          WHEN 'absent' THEN 'ABSENT' WHEN 'left_early' THEN 'LEFT_EARLY' END);
        END IF;
        IF main_code IS NULL THEN
          NEW.penalty_points := NULL; -- pending_review / invalidated: chưa chốt
          RETURN NEW;
        END IF;

        -- Hiệu trưởng không bị trừ điểm chuyên cần (vẫn ghi nhận tình trạng).
        IF EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.user_id AND u.leadership_title = 'HIEU_TRUONG') THEN
          NEW.penalty_points := 0;
          RETURN NEW;
        END IF;

        SELECT penalty_points INTO pts FROM attendance_violation_rules WHERE rule_code = main_code;
        IF main_code <> 'EXCUSED' AND main_code <> 'LEFT_EARLY' AND NEW.left_early THEN
          SELECT penalty_points INTO early FROM attendance_violation_rules WHERE rule_code = 'LEFT_EARLY';
          pts := COALESCE(pts, 0) + COALESCE(early, 0);
        END IF;
        NEW.penalty_points := COALESCE(pts, 0);
        RETURN NEW;
      END $$ LANGUAGE plpgsql;
    `);
    // penalty_points = NULL ⇒ trigger tính lại (về 0).
    await q.query(`
      UPDATE attendance_records SET penalty_points = NULL
       WHERE user_id IN (SELECT id FROM users WHERE leadership_title = 'HIEU_TRUONG')
         AND penalty_points IS DISTINCT FROM 0
    `);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE OR REPLACE FUNCTION fn_attendance_penalty() RETURNS trigger AS $$
      DECLARE
        main_code text;
        pts integer;
        early integer;
      BEGIN
        IF TG_OP = 'UPDATE'
           AND NEW.attendance_status IS NOT DISTINCT FROM OLD.attendance_status
           AND NEW.left_early IS NOT DISTINCT FROM OLD.left_early
           AND NEW.violation_rule_code IS NOT DISTINCT FROM OLD.violation_rule_code
           AND NEW.penalty_points IS NOT NULL THEN
          RETURN NEW;
        END IF;

        -- Lý do vắng/trễ/về sớm đã được chủ trì/thư ký duyệt ⇒ EXCUSED (0 điểm).
        IF EXISTS (SELECT 1 FROM meeting_participants mp
                    WHERE mp.meeting_id = NEW.meeting_id AND mp.user_id = NEW.user_id
                      AND mp.excuse_status = 'approved') THEN
          main_code := 'EXCUSED';
        ELSE
        main_code := COALESCE(NEW.violation_rule_code, CASE NEW.attendance_status
          WHEN 'present' THEN 'PRESENT' WHEN 'late' THEN 'LATE'
          WHEN 'absent' THEN 'ABSENT' WHEN 'left_early' THEN 'LEFT_EARLY' END);
        END IF;
        IF main_code IS NULL THEN
          NEW.penalty_points := NULL; -- pending_review / invalidated: chưa chốt
          RETURN NEW;
        END IF;

        SELECT penalty_points INTO pts FROM attendance_violation_rules WHERE rule_code = main_code;
        IF main_code <> 'EXCUSED' AND main_code <> 'LEFT_EARLY' AND NEW.left_early THEN
          SELECT penalty_points INTO early FROM attendance_violation_rules WHERE rule_code = 'LEFT_EARLY';
          pts := COALESCE(pts, 0) + COALESCE(early, 0);
        END IF;
        NEW.penalty_points := COALESCE(pts, 0);
        RETURN NEW;
      END $$ LANGUAGE plpgsql;
    `);
    await q.query(`
      UPDATE attendance_records SET penalty_points = NULL
       WHERE user_id IN (SELECT id FROM users WHERE leadership_title = 'HIEU_TRUONG')
    `);
  }
}
