import { BadRequestException } from '@nestjs/common';
import { writeFileSync } from 'node:fs';
import { CampusPresenceService } from './campus-presence.service';

describe('CampusPresenceService', () => {
  const now = Date.now();
  const iso = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString();
  let query: jest.Mock;
  let service: CampusPresenceService;

  beforeEach(() => {
    query = jest.fn().mockResolvedValue([
      { user_id: 'u1', full_name: 'A', employee_code: '01', role_name: 'Giảng viên', first_seen: iso(300),
        last_seen: iso(10), minutes: 290, sightings: 40, days: 1, last_source: 'face', last_direction: null,
        last_location: 'Tòa A – Thang máy giữa', plate_number: null },
      { user_id: 'u2', full_name: 'B', employee_code: '02', role_name: null, first_seen: iso(200),
        last_seen: iso(5), minutes: 195, sightings: 3, days: 1, last_source: 'gate', last_direction: 'leave',
        last_location: 'Cổng 2', plate_number: '59A12345' },
      { user_id: 'u3', full_name: 'C', employee_code: null, role_name: null, first_seen: iso(3000),
        last_seen: iso(2000), minutes: 60, sightings: 5, days: 2, last_source: 'face', last_direction: null,
        last_location: null, plate_number: null },
    ]);
    service = new CampusPresenceService({ manager: { query } } as never);
  });

  it('tính đang có mặt (thấy trong 60 phút, không phải lượt ra) và tổng hợp', async () => {
    const res = await service.list('2026-12-20', '2026-12-21');
    if (process.env.DUMP_SQL) writeFileSync(process.env.DUMP_SQL, query.mock.calls[0][0]);
    expect(query.mock.calls[0][1]).toEqual(['2026-12-20', '2026-12-21']);
    expect(res.rows.map((r) => r.isPresent)).toEqual([true, false, false]);
    expect(res.summary).toEqual({ present: 1, arrivals: 4, people: 3, totalMinutes: 545 });
    expect(res.rows[1]).toEqual(expect.objectContaining({ lastSource: 'gate', lastDirection: 'leave', plateNumber: '59A12345' }));
  });

  it('khoảng ngày ngược hoặc quá 93 ngày → 400, không truy vấn', async () => {
    await expect(service.list('2026-12-21', '2026-12-20')).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.list('2026-01-01', '2026-12-21')).rejects.toBeInstanceOf(BadRequestException);
    expect(query).not.toHaveBeenCalled();
  });
});
