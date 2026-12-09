import { MigrationInterface, QueryRunner } from 'typeorm';

/** Danh sách phòng họp và xe trường được cung cấp ngày 09/12/2026. */
export class AddUelMeetingRoomsAndSchoolVehicles20261209000005 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    // So tên/mã không phân biệt dấu, khoảng trắng, dấu chấm và tiền tố phòng.
    // Giữ nguyên phòng đã có cùng tên, kể cả phòng đồng bộ từ UEL.
    const roomKey = (column: string) =>
      `regexp_replace(regexp_replace(lower(unaccent(${column})), '[^a-z0-9]', '', 'g'), '^(rm|phonghop|phong|p)', '')`;
    const rooms = [
      ['A102', 'Phòng họp A102', 'a102'],
      ['A103', 'Phòng họp A103', 'a103'],
      ['A107', 'Phòng họp A107', 'a107'],
      ['A114', 'Phòng họp A114', 'a114'],
      ['ONLINE', 'Phòng Online', 'online'],
      ['A204BIS', 'Phòng họp A204bis', 'a204bis'],
      ['UEL-SPACE', 'UEL Space', 'uelspace'],
      ['HOI-TRUONG-A', 'Hội trường A', 'hoitruonga'],
    ];
    for (const [code, name, key] of rooms) {
      await q.query(
        `INSERT INTO rooms (room_code, room_name, source)
         SELECT $1, $2, 'manual'
         WHERE NOT EXISTS (
           SELECT 1 FROM rooms
           WHERE ${roomKey('room_code')} = $3 OR ${roomKey('room_name')} = $3
         )`,
        [code, name, key],
      );
    }

    // Không ghi đè biển đã đăng ký cho cá nhân hoặc bản ghi đang vô hiệu.
    // Migration chỉ lưu SAVP; chức năng đồng bộ biển số sẽ đẩy sang HGVision.
    const vehicles = [
      ['50M1-000.86', '50M100086', 'Xe trường 15 chỗ'],
      ['50A-013.63', '50A01363', 'Xe trường 29 chỗ'],
      ['50A-010.74', '50A01074', 'Xe trường 4 chỗ'],
    ];
    for (const [raw, plate, note] of vehicles) {
      await q.query(
        `INSERT INTO vehicle_registrations
           (user_id, owner_type, plate_raw, plate_number, vehicle_type, note, status)
         SELECT NULL, 'school', $1::varchar, $2::varchar, 'car', $3::varchar, 'active'
         WHERE NOT EXISTS (
           SELECT 1 FROM vehicle_registrations
           WHERE plate_number = $2::varchar AND deleted_at IS NULL
         )`,
        [raw, plate, note],
      );
    }
  }

  async down(): Promise<void> {
    // Dữ liệu nghiệp vụ thật có thể đã được gắn lịch, camera hoặc lượt xe.
    // Giữ lại khi hoàn tác migration để không mất liên kết phát sinh sau đó.
  }
}
