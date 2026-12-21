import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Lịch gửi báo cáo: thêm kỳ dữ liệu theo quý / học kỳ / năm học và tần suất quý / học kỳ / năm
 * (cột month_of_year cho tần suất năm).
 */
export class ReportScheduleAcademicPeriods20261221000002 implements MigrationInterface {
  name = 'ReportScheduleAcademicPeriods20261221000002';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      ALTER TABLE report_schedules ADD COLUMN IF NOT EXISTS month_of_year smallint NULL;
      ALTER TABLE report_schedules DROP CONSTRAINT IF EXISTS "CK_report_schedules_period";
      ALTER TABLE report_schedules ADD CONSTRAINT "CK_report_schedules_period" CHECK ("period" IN (
        'yesterday','last_week','last_month','month_to_date','last_quarter',
        'last_semester','semester_to_date','last_school_year','school_year_to_date'));
      ALTER TABLE report_schedules DROP CONSTRAINT IF EXISTS "CK_report_schedules_frequency";
      ALTER TABLE report_schedules ADD CONSTRAINT "CK_report_schedules_frequency" CHECK ("frequency" IN (
        'daily','weekly','monthly','quarterly','semiannual','yearly'));
      ALTER TABLE report_schedules DROP CONSTRAINT IF EXISTS "CK_report_schedules_moy";
      ALTER TABLE report_schedules ADD CONSTRAINT "CK_report_schedules_moy" CHECK (month_of_year IS NULL OR month_of_year BETWEEN 1 AND 12);
    `);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`
      UPDATE report_schedules SET period = 'last_month'
       WHERE period NOT IN ('yesterday','last_week','last_month');
      UPDATE report_schedules SET frequency = 'monthly'
       WHERE frequency NOT IN ('daily','weekly','monthly');
      ALTER TABLE report_schedules DROP CONSTRAINT IF EXISTS "CK_report_schedules_moy";
      ALTER TABLE report_schedules DROP CONSTRAINT IF EXISTS "CK_report_schedules_period";
      ALTER TABLE report_schedules ADD CONSTRAINT "CK_report_schedules_period" CHECK ("period" IN ('yesterday','last_week','last_month'));
      ALTER TABLE report_schedules DROP CONSTRAINT IF EXISTS "CK_report_schedules_frequency";
      ALTER TABLE report_schedules ADD CONSTRAINT "CK_report_schedules_frequency" CHECK ("frequency" IN ('daily','weekly','monthly'));
      ALTER TABLE report_schedules DROP COLUMN IF EXISTS month_of_year;
    `);
  }
}
