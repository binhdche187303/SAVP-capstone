import { UnauthorizedException } from '@nestjs/common';
import { VpdtApiClient, VpdtApiError, VpdtRawEvent } from './vpdt-api.client';
import { calendarTypeOf, mapVpdtEvent, parseVnDateTime, roomKeyOf, secretaryCodesOf, staffCodesOf } from './vpdt-sync.mapper';
import { VpdtPublicApiGuard } from './vpdt-public-api.guard';
import { VpdtSyncService } from './vpdt-sync.service';
import { conclusionOf, statusOf } from './vpdt-public.service';

const ev = (o: Partial<VpdtRawEvent> = {}): VpdtRawEvent => ({
  GroupCode: 'LỊCH LÃNH ĐẠO ', EventId: 19389, CreatedDate: null, UpdatedDate: '2026-11-28T10:00:00',
  Title: '  Họp   giao ban ', StartDate: '2026-11-30T08:00:00', EndDate: '2026-11-30T10:00:00',
  Location: 'P. A107', Organizer: 'Hiệu trưởng', Participant: 'Ban giám hiệu', NotifyUsers: null,
  Resources: null, IsCancelled: false, SubParticipant: null,
  Users: JSON.stringify([{ UserName: '16.087' }, { UserName: ' 16.087 ' }, { UserName: '10.001' }]),
  ...o,
});

describe('vpdt mapper', () => {
  it('parse giờ VN', () => {
    expect(parseVnDateTime('2026-11-30 08:00:00.000')!.toISOString()).toBe('2026-11-30T01:00:00.000Z');
    expect(parseVnDateTime('abc')).toBeNull();
  });
  it('GroupCode có khoảng trắng', () => {
    expect(calendarTypeOf(' LỊCH LÃNH ĐẠO ')).toBe('SCHOOL_LEADERSHIP');
    expect(calendarTypeOf('HOẠT ĐỘNG KHÁC')).toBe('SCHOOL_OTHER');
  });
  it('room key', () => {
    expect(roomKeyOf('P. A107 ')).toBe('A107');
    expect(roomKeyOf('Phòng A.107')).toBe('A107');
    expect(roomKeyOf('')).toBeNull();
  });
  it('mã CB duy nhất, Users lỗi ⇒ rỗng', () => {
    expect(staffCodesOf(ev().Users)).toEqual(['16.087', '10.001']);
    expect(staffCodesOf('NULL')).toEqual([]);
    expect(staffCodesOf('{bad')).toEqual([]);
  });
  it('mã thư ký: một mã, nhiều mã, mảng JSON, mảng thật', () => {
    expect(secretaryCodesOf('16.087')).toEqual(['16.087']);
    expect(secretaryCodesOf(' 16.087 , 10.100;16.087')).toEqual(['16.087', '10.100']);
    expect(secretaryCodesOf('["16.087","10.100"]')).toEqual(['16.087', '10.100']);
    expect(secretaryCodesOf('[{"UserName":" 16.087 "}]')).toEqual(['16.087']);
    expect(secretaryCodesOf(['16.087'])).toEqual(['16.087']);
  });
  it('chưa gắn thư ký ⇒ rỗng; API không có trường này ⇒ null', () => {
    for (const v of [null, '', '[]', 'NULL', '{bad']) expect(secretaryCodesOf(v)).toEqual([]);
    expect(secretaryCodesOf(undefined)).toBeNull();
    expect(mapVpdtEvent(ev({ OrganizingUsers: '16.087' }))!.secretaryCodes).toEqual(['16.087']);
    expect(mapVpdtEvent(ev())!.secretaryCodes).toBeNull();
  });
  it('map đầy đủ', () => {
    const m = mapVpdtEvent(ev())!;
    expect(m).toMatchObject({ eventId: '19389', title: 'Họp giao ban', calendarType: 'SCHOOL_LEADERSHIP',
      attendeeScope: 'LIST', roomKey: 'A107', endTimeFixed: false, cancelled: false });
    expect(m.attendeeComposition).toContain('Chủ trì: Hiệu trưởng');
  });
  it('EndDate ≤ StartDate ⇒ +2h; Users rỗng ⇒ ALL; Resources ưu tiên', () => {
    const m = mapVpdtEvent(ev({ EndDate: '2026-11-30T08:00:00', Users: null,
      Resources: JSON.stringify([{ ResourceName: 'Hội trường B' }]) }))!;
    expect(m.endTimeFixed).toBe(true);
    expect(m.endTime.getTime() - m.startTime.getTime()).toBe(2 * 3600 * 1000);
    expect(m.attendeeScope).toBe('NONE');
    expect(m.location).toBe('Hội trường B');
  });
  it('thiếu StartDate ⇒ null', () => {
    expect(mapVpdtEvent(ev({ StartDate: '' }))).toBeNull();
  });
});

describe('VpdtApiClient', () => {
  const res = (status: number, body: string) => Promise.resolve(new Response(body, { status }));
  it('gửi Bearer + trả lichcoquan', async () => {
    const fetchFn = jest.fn(() => res(200, JSON.stringify({ lichcoquan: [ev()] })));
    const c = new VpdtApiClient({ baseUrl: 'https://x/', token: 't', fetchFn: fetchFn as any });
    expect(await c.lichCoQuan('2026-11-30', '2026-12-07')).toHaveLength(1);
    const [url, init] = (fetchFn.mock.calls[0] as any[]);
    expect(url).toBe('https://x/modules/UEL/api.ashx?name=lichcoquan&from=2026-11-30&to=2026-12-07');
    expect(init.headers.Authorization).toBe('Bearer t');
  });
  it.each([[403, '{"error":"Forbidden"}'], [400, 'bad'], [200, '{"x":1}']])('lỗi HTTP %s', async (st, body) => {
    const c = new VpdtApiClient({ baseUrl: 'https://x', token: 't', fetchFn: (() => res(st, body)) as any });
    await expect(c.lichCoQuan('2026-11-30', '2026-12-07')).rejects.toBeInstanceOf(VpdtApiError);
  });
  it('chưa cấu hình / khoảng ngày sai', async () => {
    await expect(new VpdtApiClient({ baseUrl: '', token: '' }).lichCoQuan('2026-11-30', '2026-12-07')).rejects.toThrow('Chưa cấu hình');
    const c = new VpdtApiClient({ baseUrl: 'https://x', token: 't', fetchFn: jest.fn() as any });
    await expect(c.lichCoQuan('2026-12-07', '2026-11-30')).rejects.toThrow('Khoảng ngày');
  });
  it('timeout', async () => {
    const fetchFn = (_u: string, init: any) => new Promise((_r, rej) => init.signal.addEventListener('abort', () => {
      const e = new Error('aborted'); e.name = 'AbortError'; rej(e); }));
    const c = new VpdtApiClient({ baseUrl: 'https://x', token: 't', timeoutMs: 10, fetchFn: fetchFn as any });
    await expect(c.lichCoQuan('2026-11-30', '2026-12-07')).rejects.toThrow('timeout');
  });
});

describe('VpdtPublicApiGuard', () => {
  const ctx = (key?: string) => ({ switchToHttp: () => ({ getRequest: () => ({ headers: key ? { 'x-api-key': key } : {} }) }) }) as any;
  const guard = (k: string) => new VpdtPublicApiGuard({ get: () => k } as any);
  it('đúng key', () => expect(guard('secret').canActivate(ctx('secret'))).toBe(true));
  it('sai/thiếu key ⇒ 401', () => {
    expect(() => guard('secret').canActivate(ctx('nope'))).toThrow(UnauthorizedException);
    expect(() => guard('secret').canActivate(ctx())).toThrow(UnauthorizedException);
  });
  it('chưa cấu hình ⇒ 401', () => expect(() => guard('').canActivate(ctx('x'))).toThrow(UnauthorizedException));
});

describe('trạng thái + kết luận', () => {
  const now = new Date('2026-11-30T03:00:00Z');
  const m = (start: string, end: string, status = 'scheduled') => ({ status, start_time: new Date(start), end_time: new Date(end) });
  it('statusOf', () => {
    expect(statusOf(m('2026-11-30T04:00:00Z', '2026-11-30T05:00:00Z'), now)).toBe('PENDING');
    expect(statusOf(m('2026-11-30T02:00:00Z', '2026-11-30T05:00:00Z'), now)).toBe('IN_PROGRESS');
    expect(statusOf(m('2026-11-30T01:00:00Z', '2026-11-30T02:00:00Z'), now)).toBe('DONE');
    expect(statusOf(m('2026-11-30T04:00:00Z', '2026-11-30T05:00:00Z', 'cancelled'), now)).toBe('CANCELLED');
  });
  const base = { total: 10, present: 6, late: 1, leftEarly: 1, absent: 1, excused: 1, unmarked: 0, totalPenalty: -4 };
  it('conclusionOf', () => {
    expect(conclusionOf(base, 'DONE')).toBe('Tham dự 8/10 (80%). trễ 1, về sớm 1, vắng 1, có lý do 1. tổng điểm trừ -4.');
    expect(conclusionOf({ ...base, present: 0, late: 0, leftEarly: 0, absent: 0, excused: 0, unmarked: 10, totalPenalty: 0 }, 'PENDING')).toBe('Chưa diễn ra.');
    expect(conclusionOf(base, 'CANCELLED')).toBe('Lịch đã huỷ.');
    expect(conclusionOf({ ...base, total: 0 }, 'DONE')).toBe('Chưa có danh sách thành viên.');
  });
});

describe('ghi nhận đổi chủ trì trên VPĐT', () => {
  const users = [
    { id: 'sys', employee_code: 'SYS.VPDT', full_name: 'VPĐT Sync' },
    { id: 'a', employee_code: '01.001', full_name: 'Nguyễn Văn A' },
  ];
  const change = async (
    oldId: string,
    oldText: string | null,
    newId: string,
    newText: string,
  ) => {
    const m = mapVpdtEvent(ev({ Organizer: newText }))!;
    const query = jest.fn((sql: string, _params?: unknown[]) =>
      Promise.resolve(sql.includes('FROM users') ? users : []),
    );
    const record = (
      VpdtSyncService.prototype as unknown as {
        recordScheduleChange: (...args: unknown[]) => Promise<void>;
      }
    ).recordScheduleChange;
    await record.call(
      {},
      { query },
      {
        id: 'm',
        title: m.title,
        start_time: m.startTime,
        end_time: m.endTime,
        room_id: null,
        external_location: m.location,
        organizer_id: oldId,
        attendee_composition: oldText && `Chủ trì: ${oldText}`,
      },
      m,
      null,
      newId,
    );
    const insert = query.mock.calls.find(([sql]) => sql.includes('INSERT'));
    return insert
      ? {
          old: (insert[1]![1] as { organizer: unknown }).organizer,
          new: (insert[1]![2] as { organizer: unknown }).organizer,
        }
      : null;
  };

  it('ghi tên trên VPĐT, không ghi tên tài khoản hệ thống', async () => {
    expect(await change('sys', 'Đảng ủy', 'a', 'TS. Nguyễn Văn A')).toEqual({
      old: 'Đảng ủy',
      new: 'Nguyễn Văn A',
    });
    expect(await change('a', 'TS. Nguyễn Văn A', 'sys', 'Đảng ủy')).toEqual({
      old: 'Nguyễn Văn A',
      new: 'Đảng ủy',
    });
    expect(await change('sys', null, 'a', 'Nguyễn Văn A')).toEqual({
      old: null,
      new: 'Nguyễn Văn A',
    });
  });

  it('vẫn là người đó, chỉ vừa khớp được tài khoản: không báo đổi lịch', async () => {
    expect(
      await change('sys', 'TS. Nguyễn Văn A', 'a', 'TS. Nguyễn Văn A'),
    ).toBeNull();
  });
});

describe('VPĐT dời giờ cuộc họp đã tự bắt đầu', () => {
  /** Đồng bộ một cuộc họp đã có với giờ cũ là `old`; giờ mới theo ev() là 08:00–10:00 ngày 30/11. */
  const sync = async (old: { start?: string; end?: string } = {}) => {
    const m = mapVpdtEvent(ev())!;
    const query = jest.fn((sql: string, _params?: unknown[]) => {
      if (sql.includes('FOR UPDATE') && sql.includes('FROM meetings'))
        return Promise.resolve([
          {
            id: 'm',
            title: m.title,
            start_time: old.start ? new Date(old.start) : m.startTime,
            end_time: old.end ? new Date(old.end) : m.endTime,
          },
        ]);
      if (sql.includes('attendance.late_grace_minutes')) return Promise.resolve([{ config_value: '5' }]);
      if (sql.includes('FROM attendance_records') && sql.includes('FOR UPDATE'))
        return Promise.resolve([{ id: 'r', check_in_time: new Date('2026-11-30T08:03:00+07:00') }]);
      return Promise.resolve([]);
    });
    const self = {
      dataSource: { transaction: (f: (tx: unknown) => unknown) => f({ query }) },
      config: { get: (_k: string, d: unknown) => d },
      recordScheduleChange: jest.fn(),
    };
    const upsert = (
      VpdtSyncService.prototype as unknown as {
        upsertEvent: (...args: unknown[]) => Promise<void>;
      }
    ).upsertEvent;
    await upsert.call(self, m, null, 'org', [], {
      updated: 0,
      participantsAdded: 0,
      participantsRemoved: 0,
    });
    return query.mock.calls;
  };
  const updateSql = async () =>
    (await sync()).find(([q]) => q.includes('UPDATE meetings'))![0].replace(/\s+/g, ' ');

  it('trả về trạng thái chờ và xóa giờ thực tế cũ khi giờ mới chưa tới', async () => {
    const sql = await updateSql();
    const moved =
      "status IN ('in_progress', 'completed') AND start_time <> $4 AND $4 > now()";
    expect(sql).toContain(`WHEN ${moved} THEN 'scheduled'`);
    expect(sql).toContain(`actual_start_time = CASE WHEN ${moved} THEN NULL`);
    expect(sql).toContain(`actual_end_time = CASE WHEN ${moved} THEN NULL`);
  });

  it('đã tự đóng mà VPĐT kéo dài tới giờ chưa tới: mở lại cuộc họp', async () => {
    const sql = await updateSql();
    const extended = "status = 'completed' AND end_time <> $5 AND $4 <= now() AND $5 > now()";
    expect(sql).toContain(`WHEN ${extended} THEN 'in_progress'`);
    expect(sql).toContain(`WHEN ${extended} THEN NULL`);
  });

  it('giờ thực tế lấy theo lịch thì đi theo lịch khi VPĐT sửa giờ', async () => {
    const sql = await updateSql();
    expect(sql).toContain('WHEN actual_start_time = start_time THEN $4 ELSE actual_start_time END');
    expect(sql).toContain('WHEN actual_end_time = end_time THEN $5 ELSE actual_end_time END');
  });

  it('lùi giờ: người đã tới được tính lại theo giờ mới', async () => {
    const calls = await sync({ start: '2026-11-30T07:30:00+07:00', end: '2026-11-30T09:30:00+07:00' });
    const update = calls.find(([q]) => q.includes('UPDATE attendance_records'))!;
    expect(update[1]).toEqual([['r'], [false], [0]]);
  });

  it('dời sang ngày khác: bỏ điểm danh của giờ cũ', async () => {
    const calls = await sync({ start: '2026-11-28T08:00:00+07:00', end: '2026-11-28T10:00:00+07:00' });
    expect(calls.find(([q]) => q.includes('DELETE FROM attendance_records'))![1]).toEqual([['r']]);
  });

  it('giờ không đổi: không đụng tới điểm danh', async () => {
    const calls = await sync();
    expect(calls.some(([q]) => q.includes('UPDATE attendance_records') || q.includes('DELETE FROM attendance_records'))).toBe(false);
  });
});

describe('thư ký từ VPĐT (OrganizingUsers)', () => {
  const run = async (events: VpdtRawEvent[], existing: boolean) => {
    const query = jest.fn((sql: string, _params?: unknown[]) => {
      if (sql.includes('FROM users WHERE employee_code')) return Promise.resolve([{ id: 'sys' }]);
      if (sql.includes('unnest($1::varchar[])'))
        return Promise.resolve([
          { code: '16.087', id: 'u16' },
          { code: '10.001', id: 'u10' },
          { code: '20.002', id: 'u20' },
          { code: '99.999', id: null },
        ]);
      if (sql.includes('FOR UPDATE')) return Promise.resolve(existing ? [{ id: 'm', title: 'x' }] : []);
      if (sql.includes('INSERT INTO meetings')) return Promise.resolve([{ id: 'm' }]);
      return Promise.resolve([]);
    });
    const ds = { query, transaction: (f: (tx: unknown) => unknown) => f({ query }) };
    const service = new VpdtSyncService(
      ds as any,
      { configured: true, lichCoQuan: () => Promise.resolve(events) } as any,
      { get: (_k: string, d: unknown) => d } as any,
    );
    const result = await service.run({ from: '2026-11-30', to: '2026-12-07', trigger: 'manual' });
    expect(result.errors).toEqual([]);
    const call = (part: string) => query.mock.calls.find(([q]) => q.includes(part))!;
    return { result, call };
  };

  it('lịch mới: ghi secretary_id, không tự thêm thư ký vào danh sách dự họp', async () => {
    const { call } = await run([ev({ OrganizingUsers: '20.002' })], false);
    const [sql, params] = call('INSERT INTO meetings');
    expect(sql).toContain('secretary_id');
    expect(params).toContain('u20');
    expect(call('INSERT INTO meeting_participants')[1]).toEqual(['m', ['u16', 'u10']]);
  });

  it.each([
    ['gắn sau', { OrganizingUsers: '20.002' }, [true, 'u20']],
    ['bỏ gắn', { OrganizingUsers: null }, [true, null]],
    ['API không trả trường này: giữ thư ký cũ', {}, [false, null]],
    ['mã đầu chưa có tài khoản: lấy mã kế tiếp', { OrganizingUsers: '99.999,20.002' }, [true, 'u20']],
  ])('lịch đã có, %s', async (_ten, field, expected) => {
    const { call } = await run([ev(field)], true);
    const [sql, params] = call('UPDATE meetings SET title');
    expect(sql).toContain('secretary_id = CASE WHEN $13 THEN $14::uuid ELSE secretary_id END');
    expect(params!.slice(12)).toEqual(expected);
  });

  it.each([
    ['hai thư ký: đánh dấu cả hai', { OrganizingUsers: '16.087,10.001' }, ['u16', 'u10']],
    ['bỏ gắn: trả về thành viên thường', { OrganizingUsers: null }, []],
  ])('vai trò trong danh sách dự, %s', async (_ten, field, ids) => {
    const { call } = await run([ev(field)], true);
    const [sql, params] = call('UPDATE meeting_participants');
    expect(sql).toMatch(/THEN 'note_taker' ELSE 'attendee' END/);
    expect(sql).toMatch(/participant_role IN \('attendee', 'note_taker'\)/);
    expect(params).toEqual(['m', ids]);
  });

  it('API không trả trường thư ký: không đụng vai trò', async () => {
    const { call } = await run([ev({})], true);
    expect(call('UPDATE meeting_participants')).toBeUndefined();
  });

  it('mã thư ký chưa có tài khoản được báo trong kết quả đồng bộ', async () => {
    const { result } = await run([ev({ OrganizingUsers: '99.999' })], false);
    expect(result.missingCodes).toEqual(['99.999']);
  });
});
