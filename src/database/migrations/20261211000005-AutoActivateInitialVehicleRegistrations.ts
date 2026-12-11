import { MigrationInterface, QueryRunner } from 'typeorm';

/** Đăng ký mới được duyệt tự động; chỉ sửa/xóa tiếp tục chờ admin. */
export class AutoActivateInitialVehicleRegistrations20261211000005 implements MigrationInterface {
  name = 'AutoActivateInitialVehicleRegistrations20261211000005';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      UPDATE vehicle_registrations
         SET status = 'active',
             hgvision_sync_status = 'pending',
             hgvision_sync_error = NULL,
             hgvision_synced_at = NULL,
             updated_at = NOW()
       WHERE status = 'pending' AND deleted_at IS NULL
    `);
  }

  async down(_queryRunner: QueryRunner): Promise<void> {
    // Không tự thu hồi đăng ký đã được kích hoạt hoặc đã đồng bộ HGVision.
    // Các yêu cầu sửa/xóa trong vehicle_change_requests được giữ nguyên ở cả hai chiều.
  }
}
