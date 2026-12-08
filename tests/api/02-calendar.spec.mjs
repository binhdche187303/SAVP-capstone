import { test, expect } from './fixtures.mjs';

// Khung giờ tương lai xa để tránh đụng lịch thật; mỗi lần chạy lệch phút theo timestamp
const day = 60 * 60 * 1000 * 24;
const base = new Date(Date.now() + 60 * day);
base.setUTCHours(1, (Date.now() / 60000) % 50 | 0, 0, 0);
const slot = (h = 0) => ({
  startTime: new Date(base.getTime() + h * 3600e3).toISOString(),
  endTime: new Date(base.getTime() + (h + 1) * 3600e3).toISOString(),
});

let roomId;
const created = []; // [token-role, meetingId] để dọn

test.describe('2. Lịch (3 loại lịch, văn thư tạo, P.HC duyệt)', () => {
  test.beforeAll(async ({ api }) => {
    const s = slot(0);
    const res = await api.employee.get(`rooms/available?startTime=${s.startTime}&endTime=${s.endTime}`);
    const body = await res.json();
    const r = (body.data ?? []).find(x => (x.capacity ?? 0) >= 2) ?? body.data?.[0];
    roomId = r?.id ?? r?.roomId;
  });

  test.afterAll(async ({ api }) => {
    for (const [r, id] of created) {
      const c = await api[r].post(`meetings/${id}/cancel`, { data: { cancellationReason: '[AUTOTEST] dọn dữ liệu' } });
      if (c.ok()) continue;
      // lịch chờ duyệt không huỷ được → P.HC từ chối yêu cầu
      const list = (await (await api.manager.get('meeting-requests?limit=100')).json()).data ?? [];
      const req = list.find(x => (x.meetingId ?? x.meeting_id ?? x.meeting?.id) === id);
      if (req) await api.manager.post(`meeting-requests/${req.id}/reject`, { data: { rejectionReason: '[AUTOTEST] dọn dữ liệu' } });
    }
  });

  test('rooms/available thiếu tham số → 400', async ({ api }) => {
    const res = await api.employee.get('rooms/available');
    expect(res.status()).toBe(400);
  });

  test('có phòng trống để tạo lịch test', async () => {
    expect(roomId, 'không tìm được phòng trống').toBeTruthy();
  });

  test('student tạo lịch → 403', async ({ api }) => {
    const res = await api.student.post('meetings', { data: { title: '[AUTOTEST] SV', roomId, ...slot(0) } });
    expect(res.status()).toBe(403);
  });

  test('guard tạo lịch → 403', async ({ api }) => {
    const res = await api.guard.post('meetings', { data: { title: '[AUTOTEST] BV', roomId, ...slot(0) } });
    expect(res.status()).toBe(403);
  });

  test('validate: thiếu title → 400', async ({ api }) => {
    const res = await api.employee.post('meetings', { data: { roomId, ...slot(0) } });
    expect(res.status()).toBe(400);
  });

  test('validate: endTime trước startTime → 400', async ({ api }) => {
    const s = slot(0);
    const res = await api.employee.post('meetings', {
      data: { title: '[AUTOTEST] sai giờ', roomId, startTime: s.endTime, endTime: s.startTime },
    });
    expect(res.status()).toBe(400);
  });

  test('validate: startTime trong quá khứ → 400', async ({ api }) => {
    const res = await api.employee.post('meetings', {
      data: { title: '[AUTOTEST] quá khứ', roomId, startTime: '2020-01-01T01:00:00Z', endTime: '2020-01-01T02:00:00Z' },
    });
    expect(res.status()).toBe(400);
  });

  test('validate: roomId sai định dạng UUID → 400', async ({ api }) => {
    const res = await api.employee.post('meetings', { data: { title: '[AUTOTEST] room', roomId: 'abc', ...slot(0) } });
    expect(res.status()).toBe(400);
  });

  test('validate: calendarType không hợp lệ → 400', async ({ api }) => {
    const res = await api.employee.post('meetings', {
      data: { title: '[AUTOTEST] type', roomId, calendarType: 'XYZ', ...slot(0) },
    });
    expect(res.status()).toBe(400);
  });

  test('GV (không phải văn thư) tạo lịch SCHOOL_OTHER → 403 CALENDAR_TYPE_NOT_ALLOWED', async ({ api }) => {
    const res = await api.teacher.post('meetings', {
      data: { title: '[AUTOTEST] GV lịch trường', roomId, calendarType: 'SCHOOL_OTHER', ...slot(1) },
    });
    expect(res.status()).toBe(403);
    expect(JSON.stringify(await res.json())).toContain('CALENDAR_TYPE_NOT_ALLOWED');
  });

  test('văn thư tạo SCHOOL_LEADERSHIP với chủ trì không thuộc BGH → 400 HOST_NOT_LEADERSHIP', async ({ api, ids }) => {
    const res = await api.employee.post('meetings', {
      data: { title: '[AUTOTEST] lãnh đạo', roomId, calendarType: 'SCHOOL_LEADERSHIP', hostId: ids.employee, ...slot(2) },
    });
    expect(res.status()).toBe(400);
    expect(JSON.stringify(await res.json())).toContain('HOST_NOT_LEADERSHIP');
  });

  test('văn thư tạo SCHOOL_OTHER → 201 @smoke', async ({ api }) => {
    const res = await api.employee.post('meetings', {
      data: { title: '[AUTOTEST] lịch hoạt động khác', roomId, calendarType: 'SCHOOL_OTHER', ...slot(3) },
    });
    expect(res.status()).toBe(201);
    const id = (await res.json()).data?.id ?? (await res.json()).data?.meetingId;
    if (id) created.push(['employee', id]);
  });

  test('văn thư tạo UNIT → 201, trùng phòng cùng giờ → 409', async ({ api }) => {
    const data = { title: '[AUTOTEST] lịch đơn vị', roomId, calendarType: 'UNIT', ...slot(4) };
    const a = await api.employee.post('meetings', { data });
    expect(a.status()).toBe(201);
    const ida = (await a.json()).data?.id;
    if (ida) created.push(['employee', ida]);
    const b = await api.employee.post('meetings', { data: { ...data, title: '[AUTOTEST] trùng' } });
    if (b.status() === 201) created.push(['employee', (await b.json()).data?.id]);
    expect(b.status()).toBe(409);
  });

  test('danh sách yêu cầu duyệt: manager 200, teacher/student/guard 403', async ({ api }) => {
    expect((await api.manager.get('meeting-requests')).status()).toBe(200);
    for (const r of ['teacher', 'student', 'guard']) expect((await api[r].get('meeting-requests')).status(), r).toBe(403);
  });

  test('duyệt lịch sai quyền: teacher/employee/student approve → 403', async ({ api }) => {
    const list = await (await api.manager.get('meeting-requests?approvalStatus=pending&limit=1')).json();
    const id = list.data?.[0]?.id ?? '00000000-0000-4000-8000-000000000000';
    for (const r of ['teacher', 'employee', 'student'])
      expect((await api[r].post(`meeting-requests/${id}/approve`, { data: {} })).status(), r).toBe(403);
  });

  test('approve requestId không tồn tại → 404', async ({ api }) => {
    const res = await api.manager.post('meeting-requests/00000000-0000-4000-8000-000000000000/approve', { data: {} });
    expect(res.status()).toBe(404);
  });

  test('approve requestId sai UUID → 400', async ({ api }) => {
    expect((await api.manager.post('meeting-requests/abc/approve', { data: {} })).status()).toBe(400);
  });

  test('reject thiếu rejectionReason → 400', async ({ api }) => {
    const list = await (await api.manager.get('meeting-requests?approvalStatus=pending&limit=1')).json();
    const id = list.data?.[0]?.id ?? '00000000-0000-4000-8000-000000000000';
    expect((await api.manager.post(`meeting-requests/${id}/reject`, { data: {} })).status()).toBe(400);
  });

  test('cấu hình vai trò lịch: bizadmin 200, teacher 403', async ({ api }) => {
    expect((await api.bizadmin.get('meeting-calendar-roles')).status()).toBe(200);
    expect((await api.teacher.get('meeting-calendar-roles')).status()).toBe(403);
  });

  test('booking-context: văn thư isUnitClerk=true, GV=false', async ({ api }) => {
    const a = await (await api.employee.get('meeting-calendar-roles/booking-context')).json();
    const b = await (await api.teacher.get('meeting-calendar-roles/booking-context')).json();
    expect(a.data.isUnitClerk).toBe(true);
    expect(b.data.isUnitClerk).toBe(false);
  });
});
