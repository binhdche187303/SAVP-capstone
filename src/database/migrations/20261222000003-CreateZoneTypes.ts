import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Danh mục loại khu vực quản lý được (thêm / sửa / xoá) thay cho danh sách cố định trong code.
 *
 * - 5 loại hệ thống (room, gate, corridor, lobby, parking) giữ nguyên mã vì nghiệp vụ dựa vào chúng
 *   (cổng ANPR, chính sách khách, hiện diện khu vực...). Chỉ đổi được tên và thứ tự, không xoá.
 * - Loại tự thêm (vd "Thư viện", "Căng tin") chọn "hoạt động như" một loại hệ thống (`behavior`).
 *   zones.zone_type vẫn lưu loại hệ thống đó (không đổi logic nào), zones.zone_category lưu mã loại tự
 *   thêm để hiển thị đúng tên.
 */
export class CreateZoneTypes20261222000003 implements MigrationInterface {
  name = 'CreateZoneTypes20261222000003';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE IF NOT EXISTS zone_types (
        id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        type_code varchar(30) NOT NULL,
        type_name varchar(100) NOT NULL,
        behavior varchar(30) NOT NULL,
        is_system boolean NOT NULL DEFAULT false,
        sort_order integer NOT NULL DEFAULT 100,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT uq_zone_types_code UNIQUE (type_code),
        CONSTRAINT ck_zone_types_behavior CHECK (behavior IN ('room', 'gate', 'corridor', 'lobby', 'parking'))
      )`);
    await q.query(`
      INSERT INTO zone_types (type_code, type_name, behavior, is_system, sort_order) VALUES
        ('gate', 'Cổng ra vào', 'gate', true, 10),
        ('corridor', 'Hành lang', 'corridor', true, 20),
        ('lobby', 'Sảnh bảo vệ', 'lobby', true, 30),
        ('parking', 'Bãi đỗ xe', 'parking', true, 40),
        ('room', 'Phòng', 'room', true, 50)
      ON CONFLICT (type_code) DO NOTHING`);
    await q.query(`ALTER TABLE zones ADD COLUMN IF NOT EXISTS zone_category varchar(30) NULL`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE zones DROP COLUMN IF EXISTS zone_category`);
    await q.query(`DROP TABLE IF EXISTS zone_types`);
  }
}
