import { MigrationInterface, QueryRunner } from 'typeorm';

const STANDARD_GROUP_CODES = [
  'GRP_GATES',
  'GRP_TOA_A_HALL_MEETING',
  'GRP_HOI_TRUONG',
  'GRP_TOA_B',
  'GRP_TOA_A_SECURITY',
  'GRP_CLASSROOMS',
];

const GATE_ZONE_CODES = ['GATE_1', 'GATE_2', 'GATE_2A', 'GATE_3'];

/**
 * 1. Bỏ floor='G' ở 4 khu vực Cổng (GATE_1, GATE_2, GATE_2A, GATE_3) vì Cổng không có tầng.
 * 2. Dọn sạch các nhóm camera cũ tồn dư trên /system-admin/camera-groups,
 *    chỉ giữ lại đúng 6 nhóm chuẩn đã thống nhất (tổng 40 camera).
 */
export class CleanupGateFloorAndLegacyCameraGroups20261214000005 implements MigrationInterface {
  name = 'CleanupGateFloorAndLegacyCameraGroups20261214000005';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(
      `UPDATE zones
          SET floor = NULL,
              updated_at = NOW()
        WHERE deleted_at IS NULL
          AND zone_code = ANY($1::text[])`,
      [GATE_ZONE_CODES],
    );

    await q.query(
      `DELETE FROM camera_groups
        WHERE upper(group_code) <> ALL($1::text[])`,
      [STANDARD_GROUP_CODES],
    );
  }

  public async down(): Promise<void> {
    // Không tự khôi phục các nhóm camera cũ đã dọn.
  }
}
