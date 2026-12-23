import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Index sự kiện khuôn mặt theo cuộc họp: trang live hỏi hướng vào/ra gần nhất mỗi 5 giây.
 * Production: tạo trước bằng CREATE INDEX CONCURRENTLY (cùng tên) để không khóa ghi,
 * IF NOT EXISTS sẽ bỏ qua.
 */
export class AddFaceEventMeetingIndex20261223000003 implements MigrationInterface {
  name = 'AddFaceEventMeetingIndex20261223000003';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE INDEX IF NOT EXISTS "IDX_iot_device_events_face_meeting"
        ON iot_device_events (meeting_id, event_time DESC)
        WHERE event_type = 'ivss_face_event' AND meeting_id IS NOT NULL
    `);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX IF EXISTS "IDX_iot_device_events_face_meeting"`);
  }
}
