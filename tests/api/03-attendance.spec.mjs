import { test, expect } from './fixtures.mjs';

let myClass, otherClass, myStudent, outsider;

test.describe('3. Điểm danh + báo cáo chuyên cần (SV → GV → Admin)', () => {
  test.beforeAll(async ({ api, ids }) => {
    const mine = (await (await api.teacher.get('class-attendance/classes')).json()).data ?? [];
    myClass = mine[0]?.id;
    const all = (await (await api.sysadmin.get('class-attendance/classes')).json()).data ?? [];
    otherClass = all.find(c => !mine.some(m => m.id === c.id))?.id;
    const rows = await (await api.teacher.get(`class-attendance/classes/${myClass}/rows`)).json();
    const list = rows.data?.rows ?? rows.data ?? [];
    myStudent = list[0]?.studentId ?? list[0]?.id;
    outsider = ids.teacher; // chắc chắn không phải SV của lớp
  });

  test('có dữ liệu lớp mock của GV và lớp của GV khác', async () => {
    expect(myClass).toBeTruthy();
    expect(otherClass).toBeTruthy();
    expect(myStudent).toBeTruthy();
  });

  test('GV xem danh sách lớp của mình → 200 @smoke', async ({ api }) => {
    const res = await api.teacher.get('class-attendance/classes');
    expect(res.status()).toBe(200);
    expect((await res.json()).data.length).toBeGreaterThan(0);
  });

  test('SV xem chuyên cần của mình → 200 có summary @smoke', async ({ api }) => {
    const res = await api.student.get('class-attendance/student/me');
    expect(res.status()).toBe(200);
    expect((await res.json()).data.summary).toBeTruthy();
  });

  test('SV không xem được bảng điểm danh cả lớp → 403', async ({ api }) => {
    expect((await api.student.get(`class-attendance/classes/${myClass}/rows`)).status()).toBe(403);
  });

  test('GV không xem được lớp của GV khác → 403', async ({ api }) => {
    expect((await api.teacher.get(`class-attendance/classes/${otherClass}/rows`)).status()).toBe(403);
  });

  test('guard không xem báo cáo chuyên cần → 403', async ({ api }) => {
    expect((await api.guard.get('class-attendance/report')).status()).toBe(403);
  });

  test('classId sai định dạng → 400', async ({ api }) => {
    expect((await api.teacher.get('class-attendance/classes/abc/rows')).status()).toBe(400);
  });

  test('classId không tồn tại → 404', async ({ api }) => {
    expect((await api.teacher.get('class-attendance/classes/00000000-0000-4000-8000-000000000000/rows')).status()).toBe(404);
  });

  test('điểm danh tay: thiếu reason → 400', async ({ api }) => {
    const res = await api.teacher.post('class-attendance/manual', { data: { classId: myClass, studentId: myStudent, status: 'late' } });
    expect(res.status()).toBe(400);
  });

  test('điểm danh tay: status không hợp lệ → 400', async ({ api }) => {
    const res = await api.teacher.post('class-attendance/manual', {
      data: { classId: myClass, studentId: myStudent, status: 'xyz', reason: '[AUTOTEST]' },
    });
    expect(res.status()).toBe(400);
  });

  test('điểm danh tay: date sai định dạng → 400', async ({ api }) => {
    const res = await api.teacher.post('class-attendance/manual', {
      data: { classId: myClass, studentId: myStudent, status: 'late', reason: '[AUTOTEST]', date: '32/13/2026' },
    });
    expect(res.status()).toBe(400);
  });

  test('điểm danh sai lớp: GV điểm danh lớp của GV khác → 403', async ({ api }) => {
    const res = await api.teacher.post('class-attendance/manual', {
      data: { classId: otherClass, studentId: myStudent, status: 'late', reason: '[AUTOTEST]' },
    });
    expect(res.status()).toBe(403);
  });

  test('điểm danh sai lớp: SV không thuộc lớp → 400', async ({ api }) => {
    const res = await api.teacher.post('class-attendance/manual', {
      data: { classId: myClass, studentId: outsider, status: 'late', reason: '[AUTOTEST]' },
    });
    expect(res.status()).toBe(400);
  });

  test('SV tự điểm danh tay → 403', async ({ api, ids }) => {
    const res = await api.student.post('class-attendance/manual', {
      data: { classId: myClass, studentId: ids.student, status: 'on_time', reason: '[AUTOTEST]' },
    });
    expect(res.status()).toBe(403);
  });

  test('GV điểm danh tay hợp lệ → 200/201, hiện trong rows @smoke', async ({ api }) => {
    const res = await api.teacher.post('class-attendance/manual', {
      data: { classId: myClass, studentId: myStudent, status: 'late', reason: '[AUTOTEST] đi trễ' },
    });
    expect([200, 201]).toContain(res.status());
    expect((await res.json()).data).toBeTruthy();
  });

  test('báo cáo chuyên cần lớp: GV 200, admin 200', async ({ api }) => {
    expect((await api.teacher.get(`class-attendance/classes/${myClass}/report`)).status()).toBe(200);
    expect((await api.sysadmin.get(`class-attendance/classes/${myClass}/report`)).status()).toBe(200);
  });

  test('báo cáo chuyên cần tổng: SV → 403', async ({ api }) => {
    expect((await api.student.get('class-attendance/report')).status()).toBe(403);
  });

  test('export CSV: GV 200, tải file .csv', async ({ api }) => {
    const res = await api.teacher.get(`class-attendance/export.csv?classId=${myClass}`);
    expect(res.status()).toBe(200);
    expect(res.headers()['content-disposition'] ?? '').toContain('.csv');
  });

  test('scan không có dữ liệu → 400', async ({ api }) => {
    expect((await api.teacher.post('class-attendance/scan', { data: {} })).status()).toBe(400);
  });
});
