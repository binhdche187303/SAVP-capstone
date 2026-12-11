import { DataSource } from 'typeorm';
import { RoomType } from '../../rooms/entities/room.entity';
import {
  filterValues,
  type FilterSelection,
} from '../../../common/utils/filter-selection';

/** Intersect analytics filters with the viewer's existing room scope. */
export async function filterRoomAnalyticsScope(
  dataSource: DataSource,
  scopeRoomIds: string[] | null,
  roomType: RoomType,
  siteName?: FilterSelection<string>,
): Promise<string[]> {
  if (scopeRoomIds?.length === 0) return [];

  const sites = filterValues(siteName);
  const rows: { id: string }[] = await dataSource.query(
    `SELECT id FROM rooms
     WHERE deleted_at IS NULL AND room_type = $1
       AND ($2::uuid[] IS NULL OR id = ANY($2::uuid[]))
       AND ($3::text[] IS NULL OR site_name = ANY($3::text[]))`,
    [roomType, scopeRoomIds, sites.length ? sites : null],
  );
  return rows.map((room) => room.id);
}
