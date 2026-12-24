import { DataSource } from 'typeorm';
import { RoomType } from '../../rooms/entities/room.entity';
import {
  EFFECTIVE_ROOM_USAGES_CTE,
  MEETING_PRESENCE_LATERAL,
  filterRoomAnalyticsScope,
} from '../repositories/room-analytics-scope';

describe('EFFECTIVE_ROOM_USAGES_CTE', () => {
  it('cuộc họp không có lượt đặt: chỉ khi đã xong, lấy khoảng có người điểm danh', () => {
    const synced = EFFECTIVE_ROOM_USAGES_CTE.split('UNION ALL')[1];
    expect(synced).toContain("m.status = 'completed'");
    expect(synced).toContain('m.deleted_at IS NULL');
    expect(synced).toContain(`LEFT JOIN ${MEETING_PRESENCE_LATERAL} seen ON true`);
    expect(synced).toContain('NOT EXISTS');
  });
});

describe('MEETING_PRESENCE_LATERAL', () => {
  const sql = MEETING_PRESENCE_LATERAL.replace(/\s+/g, ' ');

  it('không ai điểm danh thì không ra dòng nào (LEAST/GREATEST bỏ qua giá trị trống)', () => {
    expect(sql).toContain('HAVING COUNT(*) > 0');
    expect(sql).toContain("ar.attendance_status <> 'invalidated'");
  });

  it('kẹp trong lịch ±30 phút, bỏ người chỉ được thấy ngoài khoảng đó', () => {
    expect(sql).toContain(
      "GREATEST(MIN(p.first_at), m.start_time - interval '30 minutes') AS first_at",
    );
    expect(sql).toContain(
      "LEAST(MAX(p.last_at), m.end_time + interval '30 minutes') AS last_at",
    );
    expect(sql).toContain(
      "WHERE p.first_at < m.end_time + interval '30 minutes' AND p.last_at > m.start_time - interval '30 minutes'",
    );
  });
});

describe('filterRoomAnalyticsScope', () => {
  const query = jest.fn();
  const source = { query } as unknown as DataSource;

  beforeEach(() => query.mockReset());

  it('filters room type and building even for an unrestricted admin', async () => {
    query.mockResolvedValue([{ id: 'meeting-room' }]);
    await expect(
      filterRoomAnalyticsScope(source, null, RoomType.MEETING_ROOM, 'Tòa A'),
    ).resolves.toEqual(['meeting-room']);
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('room_type = $1'),
      [RoomType.MEETING_ROOM, null, ['Tòa A']],
    );
    expect(query.mock.calls[0][0]).toContain('deleted_at IS NULL');
    expect(query.mock.calls[0][0]).toContain('site_name = ANY($3::text[])');
  });

  it('intersects with manager scope instead of expanding access', async () => {
    query.mockResolvedValue([{ id: 'owned-meeting-room' }]);
    const allowed = ['owned-meeting-room', 'owned-training-room'];
    await filterRoomAnalyticsScope(source, allowed, RoomType.MEETING_ROOM);
    expect(query.mock.calls[0][0]).toContain('id = ANY($2::uuid[])');
    expect(query.mock.calls[0][1]).toEqual([
      RoomType.MEETING_ROOM,
      allowed,
      null,
    ]);
  });

  it('keeps an empty permission scope empty without querying all rooms', async () => {
    await expect(
      filterRoomAnalyticsScope(source, [], RoomType.MEETING_ROOM),
    ).resolves.toEqual([]);
    expect(query).not.toHaveBeenCalled();
  });

  it('returns no rooms when the requested type has no match', async () => {
    query.mockResolvedValue([]);
    await expect(
      filterRoomAnalyticsScope(source, null, RoomType.MEETING_ROOM),
    ).resolves.toEqual([]);
  });
});
