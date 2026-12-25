import { STUDENT_ABSENCE_WARNING_RATIO, StudentAttendanceReportProvider, toStudentRow } from './student-attendance.provider.js';

describe('toStudentRow', () => {
  it('tỷ lệ = (số buổi − vắng) / số buổi, làm tròn 1 chữ số', () => {
    expect(toStudentRow({ sessions: 3, present: 0, late: 1, absent: 2 }).rate).toBe(33.3);
    expect(toStudentRow({ sessions: 10, present: 10, late: 0, absent: 0 }).rate).toBe(100);
  });
  it('đi muộn vẫn tính là có mặt', () => {
    expect(toStudentRow({ sessions: 4, present: 0, late: 4, absent: 0 }).rate).toBe(100);
  });
  it('cảnh báo khi vắng QUÁ 20%, đúng 20% thì chưa', () => {
    expect(STUDENT_ABSENCE_WARNING_RATIO).toBe(0.2);
    expect(toStudentRow({ sessions: 10, present: 8, late: 0, absent: 2 }).warning).toBe('');
    expect(toStudentRow({ sessions: 10, present: 7, late: 0, absent: 3 }).warning).toBe('Vắng quá 20%');
  });
  it('không có buổi nào → 0%, không cảnh báo, không chia cho 0', () => {
    expect(toStudentRow({ sessions: 0, present: 0, late: 0, absent: 0 })).toEqual({ rate: 0, warning: '' });
  });
});

describe('buổi chưa điểm danh', () => {
  const build = async (unmarked: number) => {
    const query = jest.fn((sql: string) => Promise.resolve(sql.includes('AS unmarked') ? [{ unmarked }] : []));
    const model = await new StudentAttendanceReportProvider({ query } as never).build(
      { from: '2026-12-01', to: '2026-12-25' }, { unrestricted: true } as never, null, new Date('2026-12-25T05:00:00Z'),
    );
    return { model, sqls: query.mock.calls.map(([sql]) => sql) };
  };

  it('cả lớp chưa có lượt điểm danh nào thì không tính là cả lớp vắng', async () => {
    const { sqls } = await build(0);
    const facts = sqls.filter((sql) => sql.includes('WITH days AS'));
    expect(facts).toHaveLength(4);
    facts.forEach((sql) => expect(sql).not.toContain('class_sessions'));
  });

  it('nói rõ có bao nhiêu buổi chưa điểm danh nên không tính', async () => {
    const { model } = await build(1985);
    expect(model.notes).toContain('Có 1.985 buổi đã diễn ra nhưng cả lớp chưa có lượt điểm danh nào; các buổi này không tính vào số liệu.');
    expect((await build(0)).model.notes!.join(' ')).not.toMatch(/chưa có lượt điểm danh nào/);
  });
});
