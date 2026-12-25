import { ForbiddenException } from '@nestjs/common';
import { AttendancePenaltyReportService } from './attendance-penalty-report.service';

/** DataSource giả: trả theo đoạn SQL nhận diện được, còn lại []. */
function makeService(opts: {
  permissions?: string[];
  roles: string[];
  ownDept: string | null;
  managed: string[];
  targetInScope?: boolean;
}) {
  const query = jest.fn(async (sql: string) => {
    if (sql.includes('SELECT department_id, leadership_title')) {
      return [{ department_id: opts.ownDept, leadership_title: null }];
    }
    if (sql.includes('FROM system_configs')) return [];
    if (sql.includes('WHERE manager_user_id = $1')) return opts.managed.map((id) => ({ id }));
    if (sql.includes('SELECT 1 FROM users WHERE id = $1 AND department_id IN')) {
      return opts.targetInScope ? [{ '?column?': 1 }] : [];
    }
    return [];
  });
  const authz = { getEffectiveRolesAndPermissions: jest.fn(async () => ({ roles: opts.roles, permissions: opts.permissions ?? defaultPermissions(opts.roles) })) };
  return { service: new AttendancePenaltyReportService({ query } as any, authz as any), query };
}

/** Quyền cấp sẵn cho từng vai trò (migration 20261225000001). */
function defaultPermissions(roles: string[]): string[] {
  return [
    ...(roles.some((r) => ['SYSTEM_ADMIN', 'BUSINESS_ADMIN'].includes(r)) ? ['attendance.report.read.all'] : []),
    ...(roles.includes('MANAGER') ? ['attendance.report.read.unit'] : []),
  ];
}

describe('AttendancePenaltyReportService — phạm vi theo quyền', () => {
  const scopeOf = async (roles: string[], permissions: string[]) =>
    (await makeService({ roles, permissions, ownDept: 'own', managed: [] }).service.resolveScope('u1')).scope;

  it('gỡ quyền thì tên vai trò không còn cho xem điểm người khác', async () => {
    expect(await scopeOf(['BUSINESS_ADMIN'], [])).toBeNull();
    expect(await scopeOf(['MANAGER'], [])).toBeNull();
  });
  it('vai trò khác được cấp quyền thì xem được đúng phạm vi', async () => {
    expect(await scopeOf(['EMPLOYEE'], ['attendance.report.read.unit'])).toBe('unit');
    expect(await scopeOf(['EMPLOYEE'], ['attendance.report.read.all'])).toBe('school');
  });
});

describe('AttendancePenaltyReportService — phạm vi trưởng đơn vị', () => {
  it('MANAGER: phạm vi = đơn vị mình là trưởng (manager_user_id), không phải đơn vị mình thuộc về', async () => {
    const { service } = makeService({ roles: ['MANAGER'], ownDept: 'own', managed: ['d1', 'd2'] });
    await expect(service.resolveScope('u1')).resolves.toEqual({
      scope: 'unit',
      departmentId: 'd1',
      departmentIds: ['d1', 'd2'],
    });
  });

  it('MANAGER chưa được gán trưởng đơn vị ⇒ dùng đơn vị mình thuộc về', async () => {
    const { service } = makeService({ roles: ['MANAGER'], ownDept: 'own', managed: [] });
    await expect(service.resolveScope('u1')).resolves.toMatchObject({ scope: 'unit', departmentIds: ['own'] });
  });

  it('EMPLOYEE ⇒ không có phạm vi tổng hợp', async () => {
    const { service } = makeService({ roles: ['EMPLOYEE'], ownDept: 'own', managed: [] });
    await expect(service.resolveScope('u1')).resolves.toMatchObject({ scope: null, departmentIds: [] });
  });

  it('trưởng đơn vị xem được chi tiết người thuộc đơn vị con', async () => {
    const { service, query } = makeService({ roles: ['MANAGER'], ownDept: 'own', managed: ['d1'], targetInScope: true });
    await expect(service.getUserDetail('u1', 'u2')).resolves.toBeDefined();
    const scopeCall = query.mock.calls.find(([sql]) => String(sql).includes('AND department_id IN'));
    expect(scopeCall?.[1]).toEqual(['u2', ['d1']]);
  });

  it('trưởng đơn vị không xem được người ngoài đơn vị', async () => {
    const { service } = makeService({ roles: ['MANAGER'], ownDept: 'own', managed: ['d1'], targetInScope: false });
    await expect(service.getUserDetail('u1', 'u2')).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('Meeting detail access history', () => {
  const meeting = { id: 'm1', startTime: '2026-12-11T07:00:00Z', effectiveEnd: '2026-12-11T09:00:00Z' };
  function setup(items: any[], events: any[]) {
    const query = jest.fn().mockResolvedValueOnce([meeting]).mockResolvedValueOnce(items).mockResolvedValueOnce(events);
    const service = new AttendancePenaltyReportService({ query } as any, {} as any);
    jest.spyOn(service, 'resolveScope').mockResolvedValue({ scope: 'unit', departmentId: 'd1', departmentIds: ['d1'] });
    return { service, query };
  }
  it('keeps repeated entries and exits, uses earliest entry and latest exit, preserves points', async () => {
    const events = ['enter', 'leave', 'enter', 'leave'].map((direction, index) => ({
      id: String(index), userId: 'u1', direction, source: 'camera', deviceId: 'cam-1', deviceCode: 'CAM-A102', deviceName: 'Camera A.102', eventTime: `2026-12-11T${String(index + 7).padStart(2, '0')}:00:00Z`,
    }));
    const { service, query } = setup([{ userId: 'u1', category: 'late', points: '-1', checkInTime: '2026-12-11T09:00:00Z', checkOutTime: '2026-12-11T09:30:00Z' }], events);
    const result = await service.getMeetingDetail('manager', 'm1');
    expect(result.items[0]).toMatchObject({ accessEvents: events, firstEntryTime: '2026-12-11T07:00:00.000Z', lastExitTime: '2026-12-11T10:00:00.000Z', category: 'late', points: -1 });
    expect(query.mock.calls[2][1]).toEqual(['m1', ['u1'], ['u1'], [],
      new Date('2026-12-11T06:30:00Z'), new Date('2026-12-11T09:15:00Z')]);
    expect(query.mock.calls[2][0]).toContain('ae.user_id = ANY($2::uuid[])');
    expect(query.mock.calls[2][0]).toContain('LEFT JOIN iot_devices ad ON ad.id = ae.device_id');
    expect(query.mock.calls[2][0]).toContain('LEFT JOIN iot_devices d ON d.id = e.device_id');
    expect(result.items[0].accessEvents[0]).toMatchObject({ deviceId: 'cam-1', deviceCode: 'CAM-A102', deviceName: 'Camera A.102' });
    expect(query.mock.calls[2][0]).toContain("e.payload_json->>'userId' = ANY($3::text[])");
  });
  it('họp ngoài trường (không gắn phòng) hiện địa điểm ghi trên VPĐT', async () => {
    const { service, query } = setup([], []);
    await service.getMeetingDetail('manager', 'm1');
    expect(query.mock.calls[0][0]).toContain('COALESCE(rm.room_name, m.external_location) AS "roomName"');
  });
  it('keeps missing exits null without manufacturing events', async () => {
    const { service } = setup([{ userId: 'u1', category: 'present', points: 0, checkInTime: '2026-12-11T07:00:00Z' }], []);
    const result = await service.getMeetingDetail('manager', 'm1');
    expect(result.items[0]).toMatchObject({ accessEvents: [], firstEntryTime: '2026-12-11T07:00:00.000Z', lastExitTime: null });
  });
  it('does not query access logs when no participants are in scope', async () => {
    const { service, query } = setup([], []);
    expect((await service.getMeetingDetail('manager', 'm1')).items).toEqual([]);
    expect(query).toHaveBeenCalledTimes(2);
  });
});


describe('Personal meeting history privacy', () => {
  function setup(roles: string[], ownsMeeting = true, isOrganizer = false) {
    const query = jest.fn(async (sql: string, params?: any[]) => {
      if (sql.includes('SELECT id FROM departments')) return [{ id: 'managed-dept' }];
      if (sql.includes('WITH base')) return [{ userId: 'self', category: 'not_recorded', points: null }];
      if (sql.includes('SELECT m.id')) return ownsMeeting ? [{ id: 'm1', startTime: '2026-12-01T07:00:00Z', endTime: '2026-12-01T08:00:00Z', attendanceEnabled: true, isOrganizer }] : [];
      return [];
    });
    const authz = { getEffectiveRolesAndPermissions: jest.fn(async () => ({ roles, permissions: defaultPermissions(roles) })) };
    return { query, service: new AttendancePenaltyReportService({ query } as any, authz as any) };
  }
  it.each(['EMPLOYEE', 'TEACHER'])('%s is restricted to self and does not use school reporting scope', async role => {
    const { service, query } = setup([role]);
    const result = await service.getPersonalMeetingHistory('self', 'm1');
    const rowsCall = query.mock.calls.find(([sql]) => sql.includes('WITH base'))!;
    expect(rowsCall[1]?.slice(2)).toEqual(['m1', false, 'self']);
    expect(rowsCall[0]).toContain('u.id = $5::uuid OR ($4::boolean AND EXISTS');
    expect(result.canViewAll).toBe(false);
    expect(result.meeting).not.toHaveProperty('isOrganizer');
    const meetingCall = query.mock.calls.find(([sql]) => sql.includes('SELECT m.id'))!;
    expect(meetingCall[0]).toContain("member.invitation_status <> 'declined'");
    expect(meetingCall[1]).toEqual(['m1', 'self']);
    expect(result.items[0].points).toBeNull();
    const eventsCall = query.mock.calls.find(([sql]) => sql.includes('FROM attendance_events ae'))!;
    expect(eventsCall[1].slice(0, 4)).toEqual(['m1', ['self'], ['self'], []]);
  });
  it('manager/admin roles still see only self when not hosting the meeting', async () => {
    const { service, query } = setup(['MANAGER', 'SYSTEM_ADMIN']);
    const result = await service.getPersonalMeetingHistory('self', 'm1');
    const rowsCall = query.mock.calls.find(([sql]) => sql.includes('WITH base'))!;
    expect(rowsCall[1]?.slice(2)).toEqual(['m1', false, 'self']);
    expect(rowsCall[0]).not.toContain('$4::uuid[] IS NULL');
    expect(result.canViewAll).toBe(false);
  });
  it('host / organizer / secretary sees every participant', async () => {
    const { service, query } = setup(['EMPLOYEE'], true, true);
    const result = await service.getPersonalMeetingHistory('self', 'm1');
    const rowsCall = query.mock.calls.find(([sql]) => sql.includes('WITH base'))!;
    expect(rowsCall[1]?.slice(2)).toEqual(['m1', true, 'self']);
    expect(rowsCall[0]).toContain('member.meeting_id = $3::uuid');
    expect(result.canViewAll).toBe(true);
    const meetingCall = query.mock.calls.find(([sql]) => sql.includes('SELECT m.id'))!;
    expect(meetingCall[0]).toContain('m.secretary_id = $2');
    expect(meetingCall[0]).toMatch(/m\.host_id = \$2 OR m\.secretary_id = \$2 OR EXISTS/);
    // Cuộc họp nhiều thư ký: người thứ hai trở đi nằm ở vai trò note_taker.
    expect(meetingCall[0]).toMatch(/participant_role = 'note_taker'[^)]*\)\) AS "isOrganizer"/);
    expect(meetingCall[0]).toMatch(/string_agg\(DISTINCT .* AS "secretaryName"/s);
  });
  it('rejects a meeting outside personal history before querying participants or snapshots', async () => {
    const { service, query } = setup(['EMPLOYEE'], false);
    await expect(service.getPersonalMeetingHistory('self', 'someone-else-meeting')).rejects.toThrow('Không tìm thấy cuộc họp trong lịch sử của bạn');
    expect(query.mock.calls.some(([sql]) => sql.includes('WITH base') || sql.includes('FROM attendance_events ae'))).toBe(false);
  });
});

describe('Danh sách điểm danh để xuất Excel', () => {
  const range = { from: '2026-12-01', to: '2026-12-24' };
  it('trưởng đơn vị chỉ lấy người của đơn vị mình, bỏ qua đơn vị tự gửi lên', async () => {
    const { service, query } = makeService({ roles: ['MANAGER'], ownDept: 'own', managed: ['d1'] });
    await expect(service.getAttendanceRecords('u1', { ...range, departmentId: 'khac', search: ' Giao Ban ' })).resolves.toEqual([]);
    const [, params] = query.mock.calls.at(-1) as unknown as [string, unknown[]];
    expect(params).toEqual([new Date('2026-11-30T17:00:00Z'), new Date('2026-12-24T17:00:00Z'), ['d1'], '%giao ban%', 50001]);
  });

  it('nhân viên không có phạm vi thì bị từ chối', async () => {
    const { service } = makeService({ roles: ['EMPLOYEE'], ownDept: 'own', managed: [] });
    await expect(service.getAttendanceRecords('u1', range)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('quá nhiều dòng thì báo chọn khoảng ngắn hơn, không trả thiếu', async () => {
    const { service, query } = makeService({ roles: ['SYSTEM_ADMIN'], ownDept: null, managed: [] });
    query.mockImplementation(async (sql: string) =>
      (sql.includes('LIMIT $5') ? Array.from({ length: 50001 }, () => ({ points: '0' })) : []) as any);
    await expect(service.getAttendanceRecords('u1', range)).rejects.toMatchObject({ response: { error: 'TOO_MANY_ROWS' } });
  });
});

describe('Cuộc họp nhiều ngày đang diễn ra', () => {
  it('bắt đầu từ trước khoảng đang xem vẫn hiện, miễn khoảng đó có chứa hiện tại; cuộc họp đã xong chỉ tính theo ngày bắt đầu', async () => {
    const { service, query } = makeService({ roles: ['SYSTEM_ADMIN'], ownDept: null, managed: [] });
    await service.getMeetingSummary('u1', { from: '2026-12-24', to: '2026-12-24' });
    const sql = String(query.mock.calls.find(([q]) => String(q).includes('WITH base AS'))![0]).replace(/\s+/g, ' ');
    expect(sql).toContain(
      "((m.start_time >= $1 AND m.start_time < $2) OR (m.start_time < $1 AND ph.phase = 'in_progress' AND NOW() >= $1 AND NOW() < $2))",
    );
  });
});
