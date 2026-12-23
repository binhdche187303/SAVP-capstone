import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Máy điểm danh: ghi chú của người quản lý, và xóa mềm. Xóa mềm để lịch sử điểm danh còn tên máy
 * và ảnh lúc quét (attendance_kiosk_scans xóa theo máy).
 */
export class AddKioskNoteAndSoftDelete20261223000005 implements MigrationInterface {
  name = 'AddKioskNoteAndSoftDelete20261223000005';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(
      `ALTER TABLE attendance_kiosks ADD COLUMN note varchar(300) NULL, ADD COLUMN deleted_at timestamptz NULL`,
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(
      `ALTER TABLE attendance_kiosks DROP COLUMN IF EXISTS note, DROP COLUMN IF EXISTS deleted_at`,
    );
  }
}
