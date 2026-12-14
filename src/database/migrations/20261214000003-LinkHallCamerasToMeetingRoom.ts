import { MigrationInterface, QueryRunner } from 'typeorm';

/** Confirmed by the user: HT-1 and HT-2 serve Hội trường A. */
export class LinkHallCamerasToMeetingRoom20261214000003 implements MigrationInterface {
  name = 'LinkHallCamerasToMeetingRoom20261214000003';

  async up(q: QueryRunner): Promise<void> {
    const rooms = (await q.query(
      `SELECT id FROM rooms
       WHERE room_code = 'HOI-TRUONG-A' AND deleted_at IS NULL`,
    )) as Array<{ id: string }>;
    if (rooms.length !== 1) {
      throw new Error('Cần đúng một phòng HOI-TRUONG-A để gắn camera Hội trường');
    }
    // Preserve any room assignment already made by an administrator.
    await q.query(
      `UPDATE iot_devices SET room_id = $1, updated_at = NOW()
       WHERE device_code IN ('HT-1', 'HT-2') AND room_id IS NULL`,
      [rooms[0].id],
    );
  }

  async down(): Promise<void> {
    // Keep confirmed real-device room links; do not remove pre-existing or
    // subsequently confirmed manual assignments when reverting the migration.
  }
}
