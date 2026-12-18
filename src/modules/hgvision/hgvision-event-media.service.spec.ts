import { NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { HgvisionEventMediaService } from './hgvision-event-media.service.js';
import type { HgvisionClient } from './hgvision.client.js';
import { toIvssFaceEvent } from './hgvision-event.mapper.js';

const EVT = '9f3339af-b2fa-40a7-9065-b7db138ae67a';
const T = '2026-12-18T08:00:30.000Z';
const T_SEC = Date.parse(T) / 1000;

describe('HgvisionEventMediaService', () => {
  let client: jest.Mocked<Pick<HgvisionClient, 'searchHistory' | 'getObjectTrajectory'>>;
  let query: jest.Mock;
  let svc: HgvisionEventMediaService;

  beforeEach(() => {
    client = { searchHistory: jest.fn(), getObjectTrajectory: jest.fn() };
    query = jest.fn();
    svc = new HgvisionEventMediaService(
      client as unknown as HgvisionClient,
      { query } as unknown as DataSource,
    );
  });

  it('sự kiện mới: dùng cameraName + firstSeen/lastSeen trong payload', async () => {
    query.mockResolvedValueOnce([
      {
        event_time: T,
        payload_json: {
          cameraName: 'T1-5',
          firstSeenAt: '2026-12-18T08:00:28.000Z',
          lastSeenAt: '2026-12-18T08:00:41.000Z',
        },
      },
    ]);
    await expect(svc.getMedia(EVT)).resolves.toEqual({
      eventId: EVT,
      cameraName: 'T1-5',
      eventTime: T,
      firstSeenAt: '2026-12-18T08:00:28.000Z',
      lastSeenAt: '2026-12-18T08:00:41.000Z',
    });
  });

  it('sự kiện cũ: đảo camera_channel_map theo channelId (alias khác dấu vẫn là 1 camera)', async () => {
    query
      .mockResolvedValueOnce([{ event_time: T, payload_json: { channelId: 7 } }])
      .mockResolvedValueOnce([
        { config_json: { 'Hành lang T5': 7, 'Hanh lang T5': 7, 'Cong 3': 3 } },
      ]);
    const media = await svc.getMedia(EVT);
    expect(media.cameraName).toBe('Hành lang T5');
    expect(media.firstSeenAt).toBe(T);
  });

  it('không đoán camera khi 1 kênh map tới 2 camera khác nhau', async () => {
    query
      .mockResolvedValueOnce([{ event_time: T, payload_json: { channelId: 7 } }])
      .mockResolvedValueOnce([{ config_json: { 'Cam A': 7, 'Cam B': 7 } }]);
    expect((await svc.getMedia(EVT)).cameraName).toBeNull();
  });

  it('quỹ đạo: tra object_id theo camera + face_ident gần nhất, lưu lại, chuẩn hoá điểm (giây → ms)', async () => {
    query
      .mockResolvedValueOnce([
        { event_time: T, payload_json: { cameraName: 'T1-5', szUid: 'NV001' } },
      ])
      .mockResolvedValueOnce(undefined); // UPDATE lưu hgObjectId
    client.searchHistory.mockResolvedValue({
      total: 3, page: 1, page_size: 50,
      data: [
        { object_id: 'far', camera_id: 'T1-5', face_ident_text: 'NV001', first_timestamp: T_SEC - 20 },
        { object_id: 'near', camera_id: 'T1-5', face_ident_text: 'NV001', first_timestamp: T_SEC + 1 },
        { object_id: 'other', camera_id: 'T1-5', face_ident_text: 'NV999', first_timestamp: T_SEC },
      ],
    });
    client.getObjectTrajectory.mockResolvedValue({
      object_type: 'pedestrian',
      points: [
        { timestamp: T_SEC + 2, x: 30, y: 40, w: 10, h: 20 },
        { timestamp: T_SEC + 1, x: 10, y: 20, w: 10, h: 20 },
      ],
      lines: [
        { line_id: 'l1', line_name: 'Cửa', camera_name: 'T1-5', camera_width: 1920, camera_height: 1080, x1: 0, y1: 500, x2: 1900, y2: 500, normal_x: 0, normal_y: 1 },
      ],
    });

    const r = await svc.getTrajectory(EVT);
    expect(client.searchHistory).toHaveBeenCalledWith(
      expect.objectContaining({ cameraIds: ['T1-5'], faceIdent: 'NV001' }),
    );
    expect(client.getObjectTrajectory).toHaveBeenCalledWith('near', 'T1-5');
    expect(query.mock.calls[1][0]).toContain('hgObjectId');
    expect(query.mock.calls[1][1]).toEqual([EVT, 'near']);
    expect(r.frame).toEqual({ width: 1920, height: 1080 });
    expect(r.points.map((p) => p.t)).toEqual([(T_SEC + 1) * 1000, (T_SEC + 2) * 1000]);
    expect(r.lines[0]).toMatchObject({ name: 'Cửa', y1: 500, normalY: 1 });
  });

  it('quỹ đạo: dùng thẳng hgObjectId đã lưu, không tra lịch sử', async () => {
    query.mockResolvedValueOnce([
      { event_time: T, payload_json: { cameraName: 'T1-5', hgObjectId: 'obj-1' } },
    ]);
    client.getObjectTrajectory.mockResolvedValue({ points: [{ timestamp: Date.parse(T), x: 1, y: 2 }] });
    const r = await svc.getTrajectory(EVT);
    expect(client.searchHistory).not.toHaveBeenCalled();
    expect(r.frame).toBeNull();
    expect(r.points[0].t).toBe(Date.parse(T)); // đã là ms thì giữ nguyên
  });

  it('báo 404 khi không có điểm quỹ đạo hoặc không xác định được camera', async () => {
    query.mockResolvedValueOnce([
      { event_time: T, payload_json: { cameraName: 'T1-5', hgObjectId: 'obj-1' } },
    ]);
    client.getObjectTrajectory.mockResolvedValue({ points: [] });
    await expect(svc.getTrajectory(EVT)).rejects.toBeInstanceOf(NotFoundException);

    query.mockResolvedValueOnce([{ event_time: T, payload_json: {} }]);
    await expect(svc.getTrajectory(EVT)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('mapper ghi object_id + camera + lần đầu/cuối thấy vào sự kiện khuôn mặt', () => {
    const evt = toIvssFaceEvent(
      { object_id: 'o1', camera_id: 'T1-5', face_ident_text: 'NV001', first_timestamp: T_SEC, last_timestamp: T_SEC + 11 },
      { 'T1-5': 7 },
    );
    expect(evt).toMatchObject({
      channelId: 7, hgObjectId: 'o1', cameraName: 'T1-5',
      firstSeenAt: T, lastSeenAt: '2026-12-18T08:00:41.000Z',
    });
  });
});
