import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Lịch VPĐT không có thành phần → attendee_scope 'NONE' (không cần điểm danh), thay vì 'ALL'.
 * Lịch VPĐT đang 'ALL' (sinh ra từ thành phần rỗng) chuyển sang 'NONE' + tắt điểm danh;
 * lần đồng bộ kế tiếp gỡ thành viên chưa có điểm danh.
 */
export class AddNoneAttendeeScope20261207000001 implements MigrationInterface {
  name = 'AddNoneAttendeeScope20261207000001';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      ALTER TABLE meetings DROP CONSTRAINT IF EXISTS "CK_meetings_attendee_scope";
      ALTER TABLE meetings ADD CONSTRAINT "CK_meetings_attendee_scope"
        CHECK (attendee_scope IN ('LIST', 'ALL', 'NONE'));
      UPDATE meetings SET attendee_scope = 'NONE', attendance_enabled = false, updated_at = now()
       WHERE external_source = 'VPDT' AND attendee_scope = 'ALL';
    `);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`
      UPDATE meetings SET attendee_scope = 'ALL', attendance_enabled = true WHERE attendee_scope = 'NONE';
      ALTER TABLE meetings DROP CONSTRAINT IF EXISTS "CK_meetings_attendee_scope";
      ALTER TABLE meetings ADD CONSTRAINT "CK_meetings_attendee_scope" CHECK (attendee_scope IN ('LIST', 'ALL'));
    `);
  }
}
