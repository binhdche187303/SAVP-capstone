import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Cuộc họp do hệ thống tự đóng: giờ kết thúc thật = giờ theo lịch.
 *
 * Trước bản này ghi lúc đóng. Bình thường chỉ lệch dưới 1 phút, nhưng cuộc họp VPĐT nhập muộn hoặc máy
 * chủ vừa bật lại thì lệch hàng giờ, làm sai giờ sử dụng phòng và khoảng thời gian tính điểm danh.
 * Nhận ra cuộc họp tự đóng qua nhật ký kết thúc họp gần nhất; người bấm kết thúc thì giữ nguyên.
 */
const LAST_END = `
  SELECT DISTINCT ON (entity_id) entity_id, user_agent, new_value_json
    FROM audit_logs
   WHERE action_type = 'end_meeting' AND entity_type = 'meeting'
   ORDER BY entity_id, created_at DESC`;

export class UseScheduledEndOfAutoClosedMeetings20261224000004 implements MigrationInterface {
  name = 'UseScheduledEndOfAutoClosedMeetings20261224000004';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      UPDATE meetings m SET actual_end_time = m.end_time
        FROM (${LAST_END}) a
       WHERE a.entity_id = m.id AND a.user_agent = 'scheduler-auto-complete'
         AND m.status = 'completed' AND m.actual_end_time > m.end_time`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`
      UPDATE meetings m SET actual_end_time = (a.new_value_json->>'actualEndTime')::timestamptz
        FROM (${LAST_END}) a
       WHERE a.entity_id = m.id AND a.user_agent = 'scheduler-auto-complete'
         AND m.status = 'completed' AND m.actual_end_time = m.end_time
         AND a.new_value_json->>'actualEndTime' IS NOT NULL`);
  }
}
