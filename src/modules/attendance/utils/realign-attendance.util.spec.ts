import type { EntityManager } from 'typeorm';
import { realignAttendance, realignCheckIn } from './realign-attendance.util';

const at = (hhmm: string, day = 24) =>
  new Date(`2026-12-${day}T${hhmm}:00+07:00`);
const slot = (from: string, to: string, day = 24) => ({
  start: at(from, day),
  end: at(to, day),
});
const old = slot('08:00', '09:30');

describe('realignCheckIn: cuộc họp đổi giờ sau khi đã có người điểm danh', () => {
  it('lùi 30 phút: người tới trước giờ mới không còn bị trễ', () => {
    expect(realignCheckIn(at('08:20'), old, slot('08:30', '10:00'), 5)).toEqual({
      isLate: false,
      lateMinutes: 0,
    });
  });

  it('lùi 30 phút: người tới trễ so với giờ mới tính trễ theo giờ mới', () => {
    expect(realignCheckIn(at('08:45'), old, slot('08:30', '10:00'), 5)).toEqual({
      isLate: true,
      lateMinutes: 15,
    });
  });

  it('dời sang buổi khác hoặc ngày khác: bỏ điểm danh của giờ cũ', () => {
    expect(realignCheckIn(at('07:55'), old, slot('14:00', '15:30'), 5)).toBeNull();
    expect(realignCheckIn(at('07:55'), old, slot('08:00', '09:30', 26), 5)).toBeNull();
    // Dời lên sớm hơn hẳn khung cũ cũng vậy.
    expect(realignCheckIn(at('07:55'), old, slot('06:00', '07:30'), 5)).toBeNull();
  });

  it('cắt ngắn: người tới sau khi họp đã xong không tính là có mặt', () => {
    expect(realignCheckIn(at('09:10'), old, slot('08:00', '09:00'), 5)).toBeNull();
  });
});

describe('realignAttendance', () => {
  const run = async (next: { start: Date; end: Date }) => {
    const query = jest.fn((sql: string, _params?: unknown[]) =>
      Promise.resolve(
        sql.trimStart().startsWith('SELECT')
          ? [
              { id: 'som', check_in_time: at('07:55') },
              { id: 'tre', check_in_time: at('08:20') },
              { id: 'rat-tre', check_in_time: at('08:50') },
            ]
          : [],
      ),
    );
    await realignAttendance({ query } as unknown as EntityManager, 'm', old, next, 5);
    const call = (verb: string) =>
      query.mock.calls.find(([sql]) => sql.trimStart().startsWith(verb));
    return { select: call('SELECT')!, update: call('UPDATE'), remove: call('DELETE') };
  };

  it('chỉ động tới điểm danh tự động chưa có người xác nhận', async () => {
    const { select } = await run(slot('08:30', '10:00'));
    expect(select[1]).toEqual(['m']);
    expect(select[0]).toContain('verified_by IS NULL');
    expect(select[0]).toContain("attendance_source = 'camera'");
    expect(select[0]).toContain("attendance_status IN ('present', 'late')");
  });

  it('khung mới còn chạm khung cũ: tính lại đúng giờ hay trễ cho từng người', async () => {
    const { update, remove } = await run(slot('08:30', '10:00'));
    expect(update![1]).toEqual([
      ['som', 'tre', 'rat-tre'],
      [false, false, true],
      [0, 0, 20],
    ]);
    expect(remove).toBeUndefined();
  });

  it('dời hẳn sang buổi khác: bỏ hết để điểm danh lại theo giờ mới', async () => {
    const { update, remove } = await run(slot('14:00', '15:30'));
    expect(remove![1]).toEqual([['som', 'tre', 'rat-tre']]);
    expect(update).toBeUndefined();
  });
});
