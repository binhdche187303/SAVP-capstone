import { Injectable } from '@nestjs/common';
import {
  HgvisionCameraService,
  LiveMediaFile,
  normName,
} from '../../hgvision/hgvision-camera.service.js';
import { LIVE_CACHE_MS, liveError } from '../meeting-live.constants.js';
import {
  MeetingLiveRepository,
  RoomCameraRow,
} from '../meeting-live.repository.js';
import type { LiveMeeting } from '../meeting-live.types.js';

export interface LiveCamera {
  deviceId: string;
  name: string;
  online: boolean;
}

/** Camera phục vụ phòng họp và video của chúng. Tên camera trên HGVision không ra khỏi đây. */
@Injectable()
export class LiveCameraService {
  private readonly rooms = new Map<
    string,
    { at: number; value: Promise<RoomCameraRow[]> }
  >();

  constructor(
    private readonly repo: MeetingLiveRepository,
    private readonly hgvision: HgvisionCameraService,
  ) {}

  async list(meeting: LiveMeeting): Promise<LiveCamera[]> {
    return (await this.matched(meeting.roomId)).map(
      ({ deviceId, name, online }) => ({ deviceId, name, online }),
    );
  }

  /** Phòng có khai camera hay không. Không hỏi HGVision nên HGVision hỏng vẫn trả lời được. */
  async hasCamera(roomId: string | null): Promise<boolean> {
    return (await this.roomCameras(roomId)).length > 0;
  }

  playlist(meeting: LiveMeeting, deviceId: string): Promise<LiveMediaFile> {
    return this.media(meeting, deviceId, null);
  }

  segment(
    meeting: LiveMeeting,
    deviceId: string,
    path: string,
  ): Promise<LiveMediaFile> {
    return this.media(meeting, deviceId, path);
  }

  private async media(
    meeting: LiveMeeting,
    deviceId: string,
    path: string | null,
  ): Promise<LiveMediaFile> {
    const isMine = (c: { deviceId: string }) => c.deviceId === deviceId;
    if (!(await this.roomCameras(meeting.roomId)).some(isMine)) {
      throw liveError('LIVE_FORBIDDEN', 'Camera không thuộc cuộc họp này');
    }
    const camera = (await this.matched(meeting.roomId)).find(isMine);
    if (!camera) {
      // Vd HGVision vừa khởi động lại, chưa liệt kê đủ camera: lỗi tạm, trình phát sẽ thử lại.
      throw liveError(
        'LIVE_CAMERA_UNAVAILABLE',
        'Camera tạm thời không có trên máy chủ camera',
      );
    }
    const base = `/api/v1/meeting-live/${meeting.id}/cameras/${deviceId}/segment`;
    return this.hgvision.liveMedia(
      camera.hgName,
      path,
      (p) => `${base}?path=${encodeURIComponent(p)}`,
    );
  }

  private async matched(
    roomId: string | null,
  ): Promise<(LiveCamera & { hgName: string })[]> {
    const rows = await this.roomCameras(roomId);
    if (rows.length === 0) return [];
    const byName = new Map(
      (await this.hgvision.listCameras()).map((c) => [normName(c.name), c]),
    );
    return rows.flatMap((r) => {
      const cam = byName.get(normName(r.cameraName));
      return cam
        ? [
            {
              deviceId: r.deviceId,
              name: r.name,
              online: cam.status === 'online',
              hgName: cam.name,
            },
          ]
        : [];
    });
  }

  private roomCameras(roomId: string | null): Promise<RoomCameraRow[]> {
    if (!roomId) return Promise.resolve([]);
    const hit = this.rooms.get(roomId);
    if (hit && Date.now() - hit.at < LIVE_CACHE_MS) return hit.value;
    const value = this.repo.roomCameras(roomId);
    this.rooms.set(roomId, { at: Date.now(), value });
    value.catch(() => this.rooms.delete(roomId));
    return value;
  }
}
