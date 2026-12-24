import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * 2026-12-24 — index theo giờ cho hai loại sự kiện `camera_*` (dữ liệu demo, giả lập).
 *
 * Nhật ký ra/vào phòng và kiểm soát cổng đọc cả hai nguồn: `ivss_*` (thật) và `camera_*`. Nhánh
 * `ivss_*` đã có index theo giờ; nhánh `camera_*` chưa có nên mỗi lần đọc DB phải dò cả bảng chỉ
 * để biết không có dòng nào. Bảng thật gần như không có loại này nên index rất nhỏ.
 *
 * ADD-ONLY. Thiếu index này các màn vẫn chạy đúng, chỉ chậm hơn. Tạo index phải đọc hết bảng một
 * lượt và khoá ghi trong lúc đó (đo thử 1,2 triệu dòng: 0,2 đến 2,5 giây); bảng lớn hơn nhiều thì tạo
 * trước bằng CREATE INDEX CONCURRENTLY cùng tên, IF NOT EXISTS sẽ bỏ qua.
 */
export class AddMockCameraEventTimeIndex20261224000001 implements MigrationInterface {
  name = 'AddMockCameraEventTimeIndex20261224000001';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_iot_device_events_camera_time"
        ON "iot_device_events" ("event_type", "event_time" DESC)
        WHERE "event_type" IN ('camera_face_event', 'camera_vehicle_event')
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_iot_device_events_camera_time"`,
    );
  }
}
