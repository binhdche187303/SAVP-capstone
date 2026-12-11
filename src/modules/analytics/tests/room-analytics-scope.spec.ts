import { DataSource } from 'typeorm';
import { RoomType } from '../../rooms/entities/room.entity';
import { filterRoomAnalyticsScope } from '../repositories/room-analytics-scope';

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
