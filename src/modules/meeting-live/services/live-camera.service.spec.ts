import type { HgvisionCameraService } from '../../hgvision/hgvision-camera.service.js';
import type {
  MeetingLiveRepository,
  RoomCameraRow,
} from '../meeting-live.repository.js';
import type { LiveMeeting } from '../meeting-live.types.js';
import { LiveCameraService } from './live-camera.service.js';

const meeting = (roomId: string | null) =>
  ({ id: 'm1', roomId }) as unknown as LiveMeeting;
const code = (c: string) => ({ response: { error: { code: c } } });

function setup() {
  const rooms: Record<string, RoomCameraRow[]> = {
    A114: [
      { deviceId: 'd1', name: 'A107 - 1', cameraName: ' cam  a107-1 ' },
      { deviceId: 'd2', name: 'A114', cameraName: 'CAM A114' },
      { deviceId: 'd3', name: 'Đã gỡ', cameraName: 'CAM CU' },
    ],
    A102: [{ deviceId: 'd9', name: 'A102', cameraName: 'CAM A102' }],
  };
  const repo = {
    roomCameras: jest.fn((id: string) => Promise.resolve(rooms[id] ?? [])),
  };
  const hgvision = {
    listCameras: jest.fn().mockResolvedValue([
      {
        name: 'CAM A107-1',
        status: 'online',
        liveUrl: '/bi-mat',
        ip: '10.0.0.1',
      },
      { name: 'CAM A114', status: 'offline' },
      { name: 'CAM A102', status: 'online' },
    ]),
    liveMedia: jest.fn(
      (_cam: string, path: string | null, toProxy: (p: string) => string) =>
        Promise.resolve({
          status: 200,
          contentType: 'x',
          body: Buffer.from(toProxy(path ?? '/abc/seg1.mp4')),
        }),
    ),
  };
  return {
    repo,
    hgvision,
    svc: new LiveCameraService(
      repo as unknown as MeetingLiveRepository,
      hgvision as unknown as HgvisionCameraService,
    ),
  };
}

describe('LiveCameraService', () => {
  it('trả camera của phòng, bỏ camera không còn trên HGVision, không lộ thông tin kỹ thuật', async () => {
    expect(await setup().svc.list(meeting('A114'))).toEqual([
      { deviceId: 'd1', name: 'A107 - 1', online: true },
      { deviceId: 'd2', name: 'A114', online: false },
    ]);
  });

  it('cuộc họp không gắn phòng thì không có camera', async () => {
    const { svc, repo } = setup();
    expect(await svc.list(meeting(null))).toEqual([]);
    expect(await svc.hasCamera(null)).toBe(false);
    expect(repo.roomCameras).not.toHaveBeenCalled();
  });

  it('hasCamera chỉ đọc DB, HGVision lỗi vẫn trả lời được', async () => {
    const { svc, hgvision } = setup();
    hgvision.listCameras.mockRejectedValue(new Error('mất kết nối'));
    expect(await svc.hasCamera('A114')).toBe(true);
    expect(await svc.hasCamera('B1')).toBe(false);
  });

  it('camera của phòng khác bị chặn, cả playlist lẫn đoạn video', async () => {
    const { svc, hgvision } = setup();
    await expect(svc.playlist(meeting('A114'), 'd9')).rejects.toMatchObject(
      code('LIVE_FORBIDDEN'),
    );
    await expect(
      svc.segment(meeting('A114'), 'd9', '/abc/seg.mp4'),
    ).rejects.toMatchObject(code('LIVE_FORBIDDEN'));
    expect(hgvision.liveMedia).not.toHaveBeenCalled();
  });

  it('camera của phòng nhưng tạm vắng trên HGVision: báo lỗi tạm thời để trình phát tự thử lại', async () => {
    const { svc, hgvision } = setup();
    await expect(svc.playlist(meeting('A114'), 'd3')).rejects.toMatchObject({
      status: 503,
      ...code('LIVE_CAMERA_UNAVAILABLE'),
    });
    expect(hgvision.liveMedia).not.toHaveBeenCalled();
  });

  it('URI trong playlist trỏ về đúng cuộc họp và camera, gọi HGVision bằng tên gốc', async () => {
    const { svc, hgvision } = setup();
    const out = await svc.playlist(meeting('A114'), 'd1');
    expect(out.body.toString()).toBe(
      '/api/v1/meeting-live/m1/cameras/d1/segment?path=%2Fabc%2Fseg1.mp4',
    );
    expect(hgvision.liveMedia).toHaveBeenCalledWith(
      'CAM A107-1',
      null,
      expect.any(Function),
    );
  });

  it('danh sách camera của phòng chỉ đọc DB một lần trong 5 giây (mỗi đoạn video đều hỏi)', async () => {
    const { svc, repo } = setup();
    await svc.segment(meeting('A114'), 'd1', '/abc/1.mp4');
    await svc.segment(meeting('A114'), 'd1', '/abc/2.mp4');
    expect(repo.roomCameras).toHaveBeenCalledTimes(1);
  });
});
