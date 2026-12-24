import { NOTE_VISIBILITY_SQL } from './note-visibility.sql.js';

// Trước đây các mức chia sẻ được nối vào câu lệnh mà không có dấu nháy, nên PostgreSQL hiểu là
// tên cột và trả lỗi `column "public_internal" does not exist`.
describe('NOTE_VISIBILITY_SQL', () => {
  it.each(['public_internal', 'participants', 'department'])(
    'mức "%s" là giá trị chữ, không phải tên cột',
    (level) => {
      expect(NOTE_VISIBILITY_SQL).toContain(`mn.visibilityLevel = '${level}'`);
    },
  );

  it('so phòng ban bằng cột thật của bảng users', () => {
    expect(NOTE_VISIBILITY_SQL).toContain('u.department_id = :departmentId');
    expect(NOTE_VISIBILITY_SQL).not.toContain('u.departmentId');
  });
});
