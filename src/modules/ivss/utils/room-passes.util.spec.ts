import {
  inferRoomDirections,
  loadLastDirections,
  loadMeetingPasses,
} from './room-passes.util.js';

const START = Date.parse('2026-12-24T04:00:00Z');
const at = (min: number) => new Date(START + min * 60_000);
const cam = (min: number, direction = 'leave', channel_id = '18') => ({
  event_time: at(min),
  direction,
  channel_id,
  source: 'camera',
});
const kiosk = (min: number) => ({
  event_time: at(min),
  direction: 'enter',
  channel_id: null,
  source: 'kiosk',
});
const infer = (events: Parameters<typeof inferRoomDirections>[0]) =>
  inferRoomDirections(events, ['18', '19'], START, 120_000);

describe('inferRoomDirections: camera hành lang gắn phòng', () => {
  it('lần đầu là vào, lần sau là ra, lần nữa là vào lại; không theo hướng cài của camera', () => {
    expect(
      infer([cam(0.7, 'leave'), cam(43, 'enter', '19'), cam(50, 'leave')]),
    ).toEqual(['enter', 'leave', 'enter']);
  });

  it('các lượt sát nhau là cùng một lần đi qua', () => {
    expect(
      infer([cam(1), cam(2, 'enter', '19'), cam(3.5), cam(40), cam(40.2)]),
    ).toEqual(['enter', 'seen', 'seen', 'leave', 'seen']);
  });

  it('đến sớm, quanh quẩn trước giờ họp: lượt cuối trước giờ họp mới là vào', () => {
    expect(infer([cam(-14), cam(-8), cam(3), cam(45)])).toEqual([
      'seen',
      'enter',
      'seen',
      'leave',
    ]);
  });

  it('đi ngang lúc 14:34 rồi 14:39 mới vào họp 14:45', () => {
    expect(infer([cam(-10.53), cam(-5.03)])).toEqual(['seen', 'enter']);
  });

  it('lần đi qua cuối trước giờ họp có nhiều lượt sát nhau: vào ở lượt đầu của lần đó', () => {
    expect(infer([cam(-12), cam(-4), cam(-3.5)])).toEqual([
      'seen',
      'enter',
      'seen',
    ]);
  });

  it('đã quét máy điểm danh trước giờ họp thì camera thấy lại không phải là vào lần nữa', () => {
    expect(infer([cam(-12), kiosk(-10), cam(-4)])).toEqual([
      'seen',
      'enter',
      'seen',
    ]);
  });

  it('đến sớm, tới tận giữa buổi mới thấy lại → ra', () => {
    expect(infer([cam(-5), cam(30)])).toEqual(['enter', 'leave']);
  });

  it('quét ở máy điểm danh luôn là vào, camera thấy ngay sau đó là cùng lần', () => {
    expect(infer([kiosk(1), cam(2), cam(30), kiosk(40), cam(55)])).toEqual([
      'enter',
      'seen',
      'leave',
      'enter',
      'leave',
    ]);
  });

  it('camera không gắn phòng giữ hướng của nó', () => {
    expect(infer([cam(0, 'enter', '5'), cam(30, 'leave', '5')])).toEqual([
      'enter',
      'leave',
    ]);
  });
});

describe('đọc từ CSDL', () => {
  const ROOM = '11111111-1111-4111-8111-111111111111';
  const row = (id: string, user_id: string, min: number, over = {}) => ({
    id,
    meeting_id: 'm1',
    user_id,
    room_id: ROOM,
    start_time: at(0),
    ...cam(min),
    ...over,
  });
  const manager = (rows: unknown[]) => ({
    query: jest.fn((sql: string) =>
      Promise.resolve(
        sql.includes('ivss.channel_room_map')
          ? [{ config_json: { '18': ROOM } }]
          : sql.includes('ivss_face_event')
            ? rows
            : [],
      ),
    ),
  });

  it('suy hướng riêng cho từng người, trả hướng vào/ra cuối cùng', async () => {
    const m = manager([
      row('a', 'u1', 1),
      row('b', 'u2', 1),
      row('c', 'u1', 40),
      row('d', 'u1', 41),
    ]);
    const passes = await loadMeetingPasses(m as never, ['m1']);
    expect(passes.map((p) => [p.id, p.direction])).toEqual([
      ['a', 'enter'],
      ['b', 'enter'],
      ['c', 'leave'],
      ['d', 'seen'],
    ]);
    const last = await loadLastDirections(m as never, ['m1']);
    expect([last.get('m1|u1'), last.get('m1|u2')]).toEqual(['leave', 'enter']);
  });

  it('không có cuộc họp thì không đọc CSDL', async () => {
    const m = manager([]);
    expect(await loadMeetingPasses(m as never, [])).toEqual([]);
    expect(m.query).not.toHaveBeenCalled();
  });
});
