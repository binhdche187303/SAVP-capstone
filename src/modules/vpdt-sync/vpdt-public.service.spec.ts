import { VpdtPublicService } from './vpdt-public.service.js';

describe('VpdtPublicService.eventAttendance', () => {
  const meeting = {
    id: '11111111-1111-1111-1111-111111111111', event_id: '123', title: 'Họp', status: 'completed',
    start_time: new Date('2026-12-18T10:45:00Z'), end_time: new Date('2026-12-18T11:00:00Z'),
    effective_end: new Date('2026-12-18T11:00:00Z'), room_id: 'room-1',
    attendee_scope: 'LIST', external_synced_at: null, calendar_type: 'UNIT', location: 'A102',
  };
  function setup() {
    const query = jest.fn(async (sql: string) => {
      if (sql.includes('FROM meetings m LEFT JOIN rooms')) return [meeting];
      if (sql.includes('WITH base')) return [{
        meeting_id: meeting.id, user_id: 'u1', category: 'present', email: 'a@uel.edu.vn',
        employee_code: 'CB01', full_name: 'Nguyễn A', department_name: 'P.HC', points: '0',
        check_in_time: new Date('2026-12-18T10:40:00Z'), check_out_time: null,
        late_minutes: null, note: null, excuse_reason: null, source: 'camera',
      }];
      if (sql.includes("config_key = 'ivss.channel_room_map'")) return [];
      if (sql.includes('served_room_ids')) return [];
      if (sql.includes('FROM attendance_events ae')) return [
        { user_id: 'u1', at: new Date('2026-12-18T10:40:00Z'), dir: 'ghi_nhan', camera: 'CAM-A102-01', src: 'camera' },
      ];
      return [];
    });
    return { query, svc: new VpdtPublicService({ query, manager: { query } } as any, { get: () => '' } as any) };
  }

  it('returns email and the entry/exit log of each attendee', async () => {
    const { svc } = setup();
    const res: any = await svc.eventAttendance('123');
    expect(res.groups.present[0]).toMatchObject({
      maCB: 'CB01', email: 'a@uel.edu.vn', hoTen: 'Nguyễn A',
      lichSuRaVao: [{ thoiGian: '2026-12-18T17:40:00+07:00', huong: 'ghi_nhan', camera: 'CAM-A102-01', nguon: 'camera' }],
    });
    expect(res.meetingId).toBe(meeting.id);
  });

  it('names the real camera for camera check-ins and does not infer room direction from corridor cameras', async () => {
    const { svc, query } = setup();
    await svc.eventAttendance('123');
    const sql = query.mock.calls.find(([q]) => q.includes('FROM attendance_events ae'))![0];
    expect(sql).toContain("config_key = 'hgvision.camera_channel_map'");
    expect(sql).toContain("ae.event_time - interval '2 minutes'");
    expect(sql).not.toContain("WHEN 'leave' THEN 'ra'");
  });

  it('accepts a SAVP meeting id (UUID) for meetings not synced from VPĐT', async () => {
    const { svc, query } = setup();
    await svc.eventAttendance(meeting.id);
    expect(query.mock.calls[0][0]).toContain('m.id = $2::uuid');
  });

  it('rejects malformed ids', async () => {
    const { svc } = setup();
    await expect(svc.eventAttendance('abc')).rejects.toThrow('eventId phải là số');
  });
});
