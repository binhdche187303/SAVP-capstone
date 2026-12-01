import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Đồng bộ Lịch cơ quan từ Văn phòng điện tử (VPĐT) UEL vào `meetings` (docs/VPDT_MEETING_ATTENDANCE.md).
 *
 * 1. meetings: nguồn ngoài (external_source='VPDT', external_event_id = EventId), địa điểm gốc,
 *    attendee_scope ('LIST' = danh sách mã CB; 'ALL' = toàn thể nhân sự → không trừ điểm).
 * 2. User hệ thống "VPĐT Sync" (employee_code SYS.VPDT, tài khoản khoá) làm organizer_id cho lịch VPĐT.
 */
export class AddVpdtExternalToMeetings20261201000001 implements MigrationInterface {
  name = 'AddVpdtExternalToMeetings20261201000001';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      ALTER TABLE meetings ADD COLUMN IF NOT EXISTS external_source varchar(20) NULL;
      ALTER TABLE meetings ADD COLUMN IF NOT EXISTS external_event_id bigint NULL;
      ALTER TABLE meetings ADD COLUMN IF NOT EXISTS external_updated_at timestamptz NULL;
      ALTER TABLE meetings ADD COLUMN IF NOT EXISTS external_location text NULL;
      ALTER TABLE meetings ADD COLUMN IF NOT EXISTS external_synced_at timestamptz NULL;
      ALTER TABLE meetings ADD COLUMN IF NOT EXISTS attendee_scope varchar(10) NOT NULL DEFAULT 'LIST';
      ALTER TABLE meetings DROP CONSTRAINT IF EXISTS "CK_meetings_attendee_scope";
      ALTER TABLE meetings ADD CONSTRAINT "CK_meetings_attendee_scope" CHECK (attendee_scope IN ('LIST', 'ALL'));
      CREATE UNIQUE INDEX IF NOT EXISTS "UQ_meetings_external_event"
        ON meetings (external_source, external_event_id)
        WHERE external_source IS NOT NULL AND deleted_at IS NULL;
    `);

    await q.query(`
      INSERT INTO users (employee_code, username, email, password_hash, full_name, position_title,
                         employment_status, account_status, must_change_password)
      SELECT 'SYS.VPDT', 'vpdt.sync', 'vpdt-sync@system.local', '!disabled', 'VPĐT Sync', 'Tài khoản hệ thống',
             'active', 'locked', false
       WHERE NOT EXISTS (SELECT 1 FROM users WHERE employee_code = 'SYS.VPDT' OR username = 'vpdt.sync')
    `);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`
      DROP INDEX IF EXISTS "UQ_meetings_external_event";
      ALTER TABLE meetings DROP CONSTRAINT IF EXISTS "CK_meetings_attendee_scope";
      ALTER TABLE meetings DROP COLUMN IF EXISTS attendee_scope;
      ALTER TABLE meetings DROP COLUMN IF EXISTS external_synced_at;
      ALTER TABLE meetings DROP COLUMN IF EXISTS external_location;
      ALTER TABLE meetings DROP COLUMN IF EXISTS external_updated_at;
      ALTER TABLE meetings DROP COLUMN IF EXISTS external_event_id;
      ALTER TABLE meetings DROP COLUMN IF EXISTS external_source;
    `);
    // User hệ thống giữ lại (có thể đã là organizer của meetings) — xoá tay nếu cần.
  }
}
