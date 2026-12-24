import type { EntityManager } from 'typeorm';
import { loadRoomChannels } from './room-channels.util.js';

type Queryable = Pick<EntityManager, 'query'>;

export const DEFAULT_PASS_GAP_SECONDS = 120;

/** Sát giờ bắt đầu người ta còn đứng ở hành lang: chưa coi lượt thấy lại là đi ra. */
const ARRIVAL_GRACE_MS = 5 * 60_000;

export interface PassEvent {
  event_time: Date | string;
  direction: string | null;
  channel_id?: string | null;
  source?: string | null;
}

export type MeetingPass = PassEvent & {
  id: string;
  meeting_id: string;
  user_id: string;
  room_id: string | null;
  start_time: Date | string;
};

export function isRoomCamera(e: PassEvent, roomChannels: string[]): boolean {
  return (
    e.source !== 'kiosk' &&
    !!e.channel_id &&
    roomChannels.includes(e.channel_id)
  );
}

/**
 * Suy ra vào/ra phòng họp của MỘT người, từ các lượt nhận diện đã xếp theo giờ.
 *
 * Camera gắn phòng đặt ở hành lang trước phòng, hướng cấu hình của nó là luồng đi trong tòa nhà
 * nên không dùng được. Lần đầu là vào; đang ở trong mà lại thấy ngoài hành lang là ra; lần sau
 * nữa là vào lại. Đến sớm mà còn bị thấy lại trước giờ họp thì lần trước mới chỉ đi ngang: lần
 * cuối trước giờ họp mới là vào. Các lượt cách nhau không quá `gapMs` là cùng một lần đi qua ('seen').
 * Đây là suy luận: camera bỏ sót một lượt thì các lượt sau bị đảo.
 */
export function inferRoomDirections(
  events: PassEvent[],
  roomChannels: string[],
  startMs: number,
  gapMs: number,
): Array<string | null> {
  const times = events.map((e) => new Date(e.event_time).getTime());
  const isSamePass = (i: number) => i > 0 && times[i] - times[i - 1] <= gapMs;
  const arrival = events.reduce(
    (found, e, i) =>
      times[i] < startMs && isRoomCamera(e, roomChannels) && !isSamePass(i)
        ? i
        : found,
    -1,
  );
  let inside = false;
  return events.map((e, i) => {
    const t = times[i];
    const samePass = isSamePass(i);
    if (!isRoomCamera(e, roomChannels)) {
      if (e.direction === 'enter') inside = true;
      if (e.direction === 'leave') inside = false;
      return e.direction;
    }
    if (
      samePass ||
      i < arrival ||
      (inside && t < startMs + ARRIVAL_GRACE_MS)
    ) {
      return 'seen';
    }
    inside = !inside;
    return inside ? 'enter' : 'leave';
  });
}

/** Khoảng cách tối đa giữa hai lượt của cùng một lần đi qua, tính bằng giây. */
export async function loadPassGapSeconds(m: Queryable): Promise<number> {
  const rows: Array<{ config_value: string | null }> = await m.query(
    `SELECT config_value FROM system_configs
      WHERE config_key = 'ivss.presence.gap_threshold_seconds' AND is_active = true
      LIMIT 1`,
  );
  const n = parseInt(rows[0]?.config_value ?? '', 10);
  return n > 0 ? n : DEFAULT_PASS_GAP_SECONDS;
}

/** Mọi lượt nhận diện + quét máy điểm danh của các cuộc họp, `direction` đã suy ra vào/ra phòng. */
export async function loadMeetingPasses(
  m: Queryable,
  meetingIds: string[],
): Promise<MeetingPass[]> {
  if (meetingIds.length === 0) return [];
  // Mốc event_time chỉ để dùng được index theo giờ (iot_device_events rất lớn).
  const rows: MeetingPass[] = await m.query(
    `SELECT s.*, mt.room_id::text AS room_id,
            COALESCE(mt.actual_start_time, mt.start_time) AS start_time
       FROM (
         SELECT e.id::text AS id, e.meeting_id::text AS meeting_id, e.payload_json->>'userId' AS user_id,
                e.event_time, e.payload_json->>'direction' AS direction,
                e.payload_json->>'channelId' AS channel_id, 'camera' AS source
           FROM iot_device_events e
          WHERE e.event_type = 'ivss_face_event'
            AND e.event_time >= (SELECT MIN(start_time) FROM meetings WHERE id = ANY($1::uuid[])) - interval '2 hours'
            AND e.meeting_id = ANY($1::uuid[])
            AND e.payload_json->>'matchState' = 'matched'
            AND e.payload_json->>'userId' <> ''
         UNION ALL
         SELECT k.id::text, k.meeting_id::text, k.user_id::text, k.event_time, 'enter', NULL, 'kiosk'
           FROM attendance_events k
          WHERE k.source_type = 'kiosk' AND k.meeting_id = ANY($1::uuid[])) s
       JOIN meetings mt ON mt.id::text = s.meeting_id
      ORDER BY s.event_time, s.id`,
    [meetingIds],
  );
  if (rows.length === 0) return [];

  const channels = await loadRoomChannels(m);
  const gapMs = (await loadPassGapSeconds(m)) * 1000;
  const byPerson = new Map<string, MeetingPass[]>();
  for (const r of rows) {
    const key = `${r.meeting_id}|${r.user_id}`;
    byPerson.set(key, [...(byPerson.get(key) ?? []), r]);
  }
  const direction = new Map<MeetingPass, string | null>();
  for (const list of byPerson.values()) {
    const dirs = inferRoomDirections(
      list,
      channels.get(list[0].room_id ?? '') ?? [],
      new Date(list[0].start_time).getTime(),
      gapMs,
    );
    list.forEach((r, i) => direction.set(r, dirs[i]));
  }
  return rows.map((r) => ({ ...r, direction: direction.get(r) ?? null }));
}

/** `meetingId|userId` → lần vào/ra phòng gần nhất. */
export async function loadLastDirections(
  m: Queryable,
  meetingIds: string[],
): Promise<Map<string, 'enter' | 'leave'>> {
  const last = new Map<string, 'enter' | 'leave'>();
  for (const p of await loadMeetingPasses(m, meetingIds)) {
    if (p.direction === 'enter' || p.direction === 'leave') {
      last.set(`${p.meeting_id}|${p.user_id}`, p.direction);
    }
  }
  return last;
}
