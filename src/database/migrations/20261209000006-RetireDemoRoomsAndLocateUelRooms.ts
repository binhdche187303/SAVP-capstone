import { MigrationInterface, QueryRunner } from 'typeorm';

export class RetireDemoRoomsAndLocateUelRooms20261209000006 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    // Xóa mềm phòng mẫu để giữ liên kết lịch sử cuộc họp và điểm danh.
    await q.query(
      `UPDATE rooms SET deleted_at = NOW(), is_active = false, updated_at = NOW()
       WHERE room_code = ANY($1) AND source = 'manual' AND deleted_at IS NULL`,
      [['RM-A101', 'RM-A102', 'RM-A201', 'RM-B301', 'RM-B302', 'RM-C401']],
    );

    // A102 trước đây bị bỏ qua vì trùng tên phòng mẫu RM-A102.
    await q.query(
      `INSERT INTO rooms (room_code, room_name, source)
       SELECT 'A102', 'Phòng họp A102', 'manual'
       WHERE NOT EXISTS (
         SELECT 1 FROM rooms WHERE deleted_at IS NULL AND (
           regexp_replace(lower(room_code), '[^a-z0-9]', '', 'g') = 'a102'
           OR room_name = 'Phòng họp A102'
         )
       )`,
    );

    // Dùng cùng các trường vị trí như phòng đã đồng bộ từ UEL.
    await q.query(
      `UPDATE rooms SET site_name = 'Cơ sở chính', campus_code = '1',
         building_code = 'A', area_name = 'A', updated_at = NOW()
       WHERE room_code = ANY($1) AND source = 'manual' AND deleted_at IS NULL`,
      [['A102', 'A103', 'A107', 'A114', 'A204BIS', 'HOI-TRUONG-A']],
    );
    await q.query(
      `UPDATE rooms SET site_name = 'Cơ sở chính', campus_code = '1',
         building_code = 'Online', area_name = 'Học và thi trực tuyến', updated_at = NOW()
       WHERE room_code = 'ONLINE' AND source = 'manual' AND deleted_at IS NULL`,
    );
    await q.query(
      `UPDATE rooms SET site_name = 'Cơ sở chính', campus_code = '1',
         building_code = NULL, area_name = NULL, updated_at = NOW()
       WHERE room_code = 'UEL-SPACE' AND source = 'manual' AND deleted_at IS NULL`,
    );
  }

  async down(): Promise<void> {
    // Không tự khôi phục phòng mẫu hoặc ghi đè vị trí đã được quản trị cập nhật.
  }
}
