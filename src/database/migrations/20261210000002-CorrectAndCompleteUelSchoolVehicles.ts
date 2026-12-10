import { MigrationInterface, QueryRunner } from 'typeorm';

/** Sửa biển xe 15 chỗ và bổ sung danh sách xe trường đã được xác nhận. */
export class CorrectAndCompleteUelSchoolVehicles20261210000002 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    // Giữ nguyên ID để các liên kết tới đăng ký cũ không bị thay đổi.
    // Nếu biển đúng đã tồn tại, dừng để đối chiếu thay vì gộp/xóa dữ liệu thật.
    await q.query(`
      DO $$
      BEGIN
        IF EXISTS (
          SELECT 1 FROM vehicle_registrations
          WHERE plate_number = '50M100086'
            AND owner_type = 'school' AND deleted_at IS NULL
        ) AND EXISTS (
          SELECT 1 FROM vehicle_registrations
          WHERE plate_number = '50M00086' AND deleted_at IS NULL
        ) THEN
          RAISE EXCEPTION 'Cả biển 50M1-000.86 và 50M-000.86 đang tồn tại. Cần đối chiếu đăng ký trước khi sửa biển xe trường.';
        END IF;
      END $$;
    `);

    await q.query(`
      UPDATE vehicle_registrations
      SET plate_raw = '50M-000.86', plate_number = '50M00086',
          hgvision_sync_status = 'pending', hgvision_synced_at = NULL,
          hgvision_sync_error = NULL, updated_at = NOW()
      WHERE plate_number = '50M100086'
        AND owner_type = 'school' AND deleted_at IS NULL
    `);

    const vehicles = [
      ['50M-000.86', '50M00086', 'Xe trường 15 chỗ'],
      ['50A-013.63', '50A01363', 'Xe trường 29 chỗ'],
      ['50A-010.74', '50A01074', 'Xe trường 4 chỗ'],
      ['50A-022.42', '50A02242', 'Xe trường 7 chỗ'],
      ['50M-000.87', '50M00087', 'Xe trường 7 chỗ'],
    ];
    for (const [raw, plate, note] of vehicles) {
      // Không ghi đè đăng ký cá nhân hoặc kích hoạt lại xe đã tạm dừng.
      // Chỉ đánh dấu chờ đồng bộ; migration không gọi máy chủ HGVision.
      await q.query(
        `INSERT INTO vehicle_registrations
           (user_id, owner_type, plate_raw, plate_number, vehicle_type, note,
            status, hgvision_sync_status)
         SELECT NULL, 'school', $1::varchar, $2::varchar, 'car', $3::varchar,
                'active', 'pending'
         WHERE NOT EXISTS (
           SELECT 1 FROM vehicle_registrations
           WHERE plate_number = $2::varchar AND deleted_at IS NULL
         )`,
        [raw, plate, note],
      );
    }
  }

  async down(): Promise<void> {
    // Giữ dữ liệu xe thật và biển đã sửa; không xóa xe hoặc khôi phục biển sai.
  }
}
