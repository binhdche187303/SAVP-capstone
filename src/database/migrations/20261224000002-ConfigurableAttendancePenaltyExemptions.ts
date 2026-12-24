import { MigrationInterface, QueryRunner } from 'typeorm';

/** Thân hàm trigger chung; `points(code)` là biểu thức lấy điểm của một mã vi phạm. */
const penaltyTrigger = (points: (code: string) => string, before = '') => `
  CREATE OR REPLACE FUNCTION fn_attendance_penalty() RETURNS trigger AS $$
  DECLARE
    main_code text;
    pts integer;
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
    ${before}
    pts := COALESCE(${points('main_code')}, 0);
    IF main_code NOT IN ('EXCUSED', 'LEFT_EARLY') AND NEW.left_early THEN
      pts := pts + COALESCE(${points("'LEFT_EARLY'")}, 0);
    END IF;
    NEW.penalty_points := pts;
    RETURN NEW;
  END $$ LANGUAGE plpgsql;`;

/**
 * Miễn trừ điểm chuyên cần cuộc họp cấu hình được, thay cho luật cứng "Hiệu trưởng = 0 điểm".
 * - attendance_penalty_exemptions: mỗi dòng là một chức danh Ban Giám hiệu HOẶC một người, kèm các
 *   loại vi phạm không trừ điểm: LATE, LEFT_EARLY, ABSENT, OTHER (hình thức ghi nhận thủ công).
 * - fn_attendance_rule_points(user, mã): nơi DUY NHẤT tính điểm của một mã cho một người
 *   (trigger, báo cáo điểm, danh sách điểm danh, API VPĐT cùng gọi). Miễn trừ chỉ bỏ điểm trừ,
 *   tình trạng vẫn được ghi nhận.
 * - Đổi chức danh (màn Vai trò lịch họp, sửa tài khoản, đồng bộ UEL) ⇒ trigger trên users tính lại điểm.
 * - Mặc định: 4 chức danh Ban Giám hiệu được miễn cả 4 loại, tính cả cuộc họp đã qua.
 */
export class ConfigurableAttendancePenaltyExemptions20261224000002 implements MigrationInterface {
  name = 'ConfigurableAttendancePenaltyExemptions20261224000002';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE IF NOT EXISTS attendance_penalty_exemptions (
        id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        leadership_title varchar(50) UNIQUE,
        user_id          uuid UNIQUE REFERENCES users(id) ON DELETE CASCADE,
        rule_codes       text[] NOT NULL DEFAULT '{}',
        updated_by       uuid,
        updated_at       timestamptz NOT NULL DEFAULT NOW(),
        CONSTRAINT ck_penalty_exemption_target CHECK (num_nonnulls(leadership_title, user_id) = 1),
        CONSTRAINT ck_penalty_exemption_codes CHECK (rule_codes <@ ARRAY['LATE', 'LEFT_EARLY', 'ABSENT', 'OTHER'])
      );

      CREATE OR REPLACE FUNCTION fn_attendance_rule_points(p_user uuid, p_code text) RETURNS integer AS $$
        SELECT CASE
                 WHEN r.penalty_points < 0 AND p_code NOT IN ('PRESENT', 'EXCUSED') AND EXISTS (
                   SELECT 1 FROM attendance_penalty_exemptions e
                    WHERE (e.user_id = p_user
                           OR e.leadership_title = (SELECT u.leadership_title FROM users u WHERE u.id = p_user))
                      AND CASE WHEN p_code IN ('LATE', 'LEFT_EARLY', 'ABSENT') THEN p_code ELSE 'OTHER' END = ANY(e.rule_codes))
                 THEN 0 ELSE r.penalty_points END
          FROM attendance_violation_rules r WHERE r.rule_code = p_code;
      $$ LANGUAGE sql STABLE;

      -- penalty_points = NULL ⇒ trigger tính lại; chỉ đụng bản ghi thuộc loại vi phạm vừa đổi miễn trừ.
      CREATE OR REPLACE FUNCTION fn_recalc_attendance_penalty(p_users uuid[], p_codes text[]) RETURNS void AS $$
        UPDATE attendance_records ar SET penalty_points = NULL
         WHERE ar.user_id = ANY(p_users) AND ar.penalty_points IS NOT NULL
           AND ((ar.left_early AND 'LEFT_EARLY' = ANY(p_codes))
                OR CASE
                     WHEN ar.violation_rule_code IN ('PRESENT', 'EXCUSED', 'LATE', 'LEFT_EARLY', 'ABSENT') THEN ar.violation_rule_code
                     WHEN ar.violation_rule_code IS NOT NULL THEN 'OTHER'
                     ELSE upper(ar.attendance_status::text) END = ANY(p_codes));
      $$ LANGUAGE sql;
    `);
    await q.query(penaltyTrigger((code) => `fn_attendance_rule_points(NEW.user_id, ${code})`));
    await q.query(`
      CREATE OR REPLACE FUNCTION fn_leadership_penalty_recalc() RETURNS trigger AS $$
      DECLARE
        codes text[];
      BEGIN
        SELECT array_agg(DISTINCT c) INTO codes
          FROM attendance_penalty_exemptions e, unnest(e.rule_codes) c
         WHERE e.leadership_title IN (OLD.leadership_title, NEW.leadership_title);
        IF codes IS NOT NULL THEN
          PERFORM fn_recalc_attendance_penalty(ARRAY[NEW.id], codes);
        END IF;
        RETURN NULL;
      END $$ LANGUAGE plpgsql;

      DROP TRIGGER IF EXISTS trg_leadership_penalty_recalc ON users;
      CREATE TRIGGER trg_leadership_penalty_recalc AFTER UPDATE OF leadership_title ON users
        FOR EACH ROW WHEN (OLD.leadership_title IS DISTINCT FROM NEW.leadership_title)
        EXECUTE FUNCTION fn_leadership_penalty_recalc();

      INSERT INTO attendance_penalty_exemptions (leadership_title, rule_codes)
      SELECT t, ARRAY['LATE', 'LEFT_EARLY', 'ABSENT', 'OTHER']
        FROM unnest(ARRAY['HIEU_TRUONG', 'PHO_HIEU_TRUONG', 'BI_THU', 'PHO_BI_THU']) t
      ON CONFLICT (leadership_title) DO NOTHING;

      SELECT fn_recalc_attendance_penalty(
        ARRAY(SELECT id FROM users WHERE leadership_title IS NOT NULL),
        ARRAY['LATE', 'LEFT_EARLY', 'ABSENT', 'OTHER']);
    `);
  }

  /** Về luật cũ: chỉ Hiệu trưởng 0 điểm. */
  public async down(q: QueryRunner): Promise<void> {
    await q.query(
      penaltyTrigger(
        (code) => `(SELECT penalty_points FROM attendance_violation_rules WHERE rule_code = ${code})`,
        `IF EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.user_id AND u.leadership_title = 'HIEU_TRUONG') THEN
      NEW.penalty_points := 0;
      RETURN NEW;
    END IF;`,
      ),
    );
    await q.query(`
      SELECT fn_recalc_attendance_penalty(
        ARRAY(SELECT id FROM users WHERE leadership_title IS NOT NULL
              UNION SELECT user_id FROM attendance_penalty_exemptions WHERE user_id IS NOT NULL),
        ARRAY['LATE', 'LEFT_EARLY', 'ABSENT', 'OTHER']);
      DROP TRIGGER IF EXISTS trg_leadership_penalty_recalc ON users;
      DROP FUNCTION IF EXISTS fn_leadership_penalty_recalc();
      DROP FUNCTION IF EXISTS fn_recalc_attendance_penalty(uuid[], text[]);
      DROP FUNCTION IF EXISTS fn_attendance_rule_points(uuid, text);
      DROP TABLE IF EXISTS attendance_penalty_exemptions;
    `);
  }
}
