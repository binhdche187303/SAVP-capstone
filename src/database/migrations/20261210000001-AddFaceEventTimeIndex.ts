import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * 2026-12-10 — index cho tổng quan ra/vào TẤT CẢ khu vực (GET /ivss/zones/access-log), FE poll 2s.
 *
 * Trước: zoneId null → `($3::uuid IS NULL OR e.zone_id = $3::uuid)` không dùng được
 * IDX_iot_device_events_zone_time, và sự kiện mặt chưa có index theo thời gian (chỉ có
 * partial cho xe) → COUNT + ORDER BY event_time DESC LIMIT quét toàn bảng mỗi lần gọi.
 *
 * Partial (chỉ ivss_face_event) — bảng trộn cả sự kiện xe, không phình index vô ích.
 *
 * ADD-ONLY. Production: tạo trước bằng CREATE INDEX CONCURRENTLY (cùng tên) để không
 * khoá ghi — IF NOT EXISTS sẽ bỏ qua (mirror AddVehicleHistoryIndexes20261008000001).
 */
export class AddFaceEventTimeIndex20261210000001 implements MigrationInterface {
  name = 'AddFaceEventTimeIndex20261210000001';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_iot_device_events_face_time"
        ON "iot_device_events" ("event_time" DESC)
        WHERE "event_type" = 'ivss_face_event'
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_iot_device_events_face_time"`,
    );
  }
}
