import { ZonePresenceTimelineService } from './zone-presence-timeline.service.js';

// Dòng thời gian dùng CÙNG nguồn với tab "Nhật ký ra/vào" (lượt camera nhận diện khuôn mặt), nên mọi khu
// vực (kể cả cổng) hiện cùng một kiểu và số ở hai tab khớp nhau: tất cả = người quen + người lạ.
const from = new Date('2026-12-24T00:00:00+07:00');
const to = new Date('2026-12-24T23:59:59+07:00');

function setup(
  hours: Array<{ hour: number; matched: string; stranger: string }>,
  recent: Array<{ event_time: Date; user_id: string | null }> = [],
  zones: unknown[] = [{ id: 'z' }],
) {
  const query = jest.fn((sql: string, _params?: unknown[]) =>
    Promise.resolve(
      sql.includes('FROM zones') ? zones : sql.includes('GROUP BY') ? hours : recent,
    ),
  );
  const service = new ZonePresenceTimelineService({ query } as any);
  const callOf = (part: string) => query.mock.calls.find(([sql]) => sql.includes(part))!;
  return { service, query, callOf };
}

const HOURS = [
  { hour: 8, matched: '10', stranger: '60' },
  { hour: 17, matched: '5', stranger: '25' },
];

describe('ZonePresenceTimelineService (ZPT-001 / UC-119)', () => {
  it('khu vực không tồn tại → 404; khoảng quá 1 năm → 400', async () => {
    await expect(setup([], [], []).service.getTimeline('z', from, to)).rejects.toMatchObject({ status: 404 });
    await expect(
      setup([]).service.getTimeline('z', from, new Date('2028-01-01T00:00:00Z')),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('đếm theo giờ từ lượt nhận diện khuôn mặt, không trộn lượt đếm đầu người', async () => {
    const { service, query, callOf } = setup(HOURS, [
      { event_time: new Date('2026-12-24T10:00:00Z'), user_id: null },
      { event_time: new Date('2026-12-24T01:00:00Z'), user_id: 'u1' },
    ]);
    const r = await service.getTimeline('z', from, to);

    expect(r.statusCounts).toEqual({ all: 100, matched: 15, stranger: 85 });
    expect(r.summary.total).toBe(100);
    expect(r.summary.hourly).toHaveLength(24);
    expect(r.summary.hourly[8]).toEqual({ hour: 8, appear: 70 });
    expect(r.summary.hourly[9]).toEqual({ hour: 9, appear: 0 });
    // Cũ → mới, giao diện tự đảo lại.
    expect(r.events).toEqual([
      { eventTime: '2026-12-24T01:00:00.000Z', eventType: 'appear', userId: 'u1', isStranger: false },
      { eventTime: '2026-12-24T10:00:00.000Z', eventType: 'appear', userId: null, isStranger: true },
    ]);
    expect(callOf('GROUP BY')[0]).toContain('FROM iot_device_events e');
    expect(callOf('GROUP BY')[0]).toContain("AT TIME ZONE 'Asia/Ho_Chi_Minh'");
    expect(query.mock.calls.some(([sql]) => sql.includes('zone_presence_events'))).toBe(false);
  });

  it.each([
    ['matched', 15, 10, 'IS NOT NULL'],
    ['stranger', 85, 60, 'IS NULL'],
  ] as const)('lọc %s: biểu đồ và danh sách theo bộ lọc, số trên nút lọc vẫn tính cả khoảng', async (status, total, at8, condition) => {
    const { service, callOf } = setup(HOURS);
    const r = await service.getTimeline('z', from, to, undefined, status);
    expect(r.statusCounts).toEqual({ all: 100, matched: 15, stranger: 85 });
    expect(r.summary.total).toBe(total);
    expect(r.summary.hourly[8].appear).toBe(at8);
    expect(callOf('LIMIT')[0]).toContain(`NULLIF(e.payload_json->>'userId', '') ${condition}`);
  });

  it('lọc đúng một người', async () => {
    const { service, query } = setup([{ hour: 8, matched: '3', stranger: '0' }]);
    const r = await service.getTimeline('z', from, to, 'u1');
    expect(r.summary.total).toBe(3);
    for (const [sql, params] of query.mock.calls.slice(1)) {
      expect(sql).toContain("e.payload_json->>'userId' = $4");
      expect(params![3]).toBe('u1');
    }
  });

  it('không có lượt nào → cùng khuôn dữ liệu với số 0, không hỏi danh sách', async () => {
    const { service, query } = setup([]);
    const r = await service.getTimeline('z', from, to);
    expect(r).toMatchObject({ events: [], statusCounts: { all: 0, matched: 0, stranger: 0 }, summary: { total: 0 } });
    expect(r.summary.hourly).toHaveLength(24);
    expect(query).toHaveBeenCalledTimes(2);
  });
});
