import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * 2026-12-11 — gỡ tính năng "Trang thiết bị" (equipment).
 *
 * - Bỏ FK + cột iot_devices.equipment_id.
 * - DROP bảng equipments.
 * - Xoá role_permissions + permissions có mã `equipment.%`.
 *
 * Giữ nguyên: cờ phòng has_camera/has_microphone/has_display, audit_logs lịch sử,
 * giá trị enum notification EQUIPMENT_* (dữ liệu cũ).
 *
 * Idempotent (IF EXISTS). down() là no-op — không khôi phục dữ liệu đã xoá.
 */
export class RemoveEquipment20261211000001 implements MigrationInterface {
  name = 'RemoveEquipment20261211000001';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // Drop mọi FK trên iot_devices.equipment_id (tên constraint không cố định).
    await queryRunner.query(`
      DO $$
      DECLARE c record;
      BEGIN
        FOR c IN
          SELECT con.conname
            FROM pg_constraint con
            JOIN pg_class rel ON rel.oid = con.conrelid
            JOIN pg_attribute att ON att.attrelid = rel.oid AND att.attnum = ANY(con.conkey)
           WHERE rel.relname = 'iot_devices'
             AND con.contype = 'f'
             AND att.attname = 'equipment_id'
        LOOP
          EXECUTE format('ALTER TABLE iot_devices DROP CONSTRAINT %I', c.conname);
        END LOOP;
      END $$;
    `);
    await queryRunner.query(
      `ALTER TABLE IF EXISTS iot_devices DROP COLUMN IF EXISTS equipment_id`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS equipments CASCADE`);

    await queryRunner.query(`
      DELETE FROM role_permissions
       WHERE permission_id IN (
         SELECT id FROM permissions WHERE permission_code LIKE 'equipment.%'
       )
    `);
    await queryRunner.query(
      `DELETE FROM permissions WHERE permission_code LIKE 'equipment.%'`,
    );
  }

  public async down(): Promise<void> {
    // No-op: tính năng đã gỡ, không tái tạo bảng/quyền.
  }
}
