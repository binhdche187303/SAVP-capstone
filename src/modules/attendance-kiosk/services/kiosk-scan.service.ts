import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { saveEventSnapshot } from '../../../common/utils/save-event-snapshot.util.js';
import { getAttendanceLateGraceMinutes } from '../../attendance/utils/get-late-grace-minutes.util.js';
import { insertAttendanceOnce } from '../../attendance/utils/insert-attendance-once.util.js';
import {
  HgvisionClient,
  HgvisionError,
} from '../../hgvision/hgvision.client.js';
import { HGVISION_CLIENT } from '../../hgvision/hgvision.constants.js';
import { RedisService } from '../../redis/redis.service.js';
import { StorageService } from '../../storage/storage.service.js';
import { WebsocketService } from '../../websocket/websocket.service.js';
import {
  DEFAULT_KIOSK_MIN_MATCH_SCORE,
  KIOSK_MAX_SCANS_PER_MINUTE,
  KIOSK_PHOTO_ENTITY,
  kioskError,
} from '../attendance-kiosk.constants.js';
import {
  AttendanceKioskRepository,
  Invitee,
} from '../attendance-kiosk.repository.js';
import type {
  Kiosk,
  KioskMeeting,
  ScanResult,
} from '../attendance-kiosk.types.js';
import { openMeetings } from '../utils/open-meetings.util.js';
import { FaceMatch, pickMatch } from '../utils/pick-match.util.js';

/** Một lượt quét: ảnh → HGVision nhận người → kiểm tra danh sách họp → ghi điểm danh. */
@Injectable()
export class KioskScanService {
  private readonly logger = new Logger(KioskScanService.name);

  constructor(
    private readonly repo: AttendanceKioskRepository,
    @Inject(HGVISION_CLIENT) private readonly hgvision: HgvisionClient,
    private readonly redis: RedisService,
    private readonly websocket: WebsocketService,
    private readonly storage: StorageService,
    private readonly dataSource: DataSource,
    private readonly config: ConfigService,
  ) {}

  async scan(
    kiosk: Kiosk,
    image: Buffer,
    now: Date = new Date(),
  ): Promise<ScanResult> {
    if (!kiosk.roomId) return { outcome: 'no_meeting' };
    const open = openMeetings(
      await this.repo.roomMeetings(kiosk.roomId, now),
      now,
    );
    if (open.length === 0) return { outcome: 'no_meeting' };

    await this.assertNotFlooding(kiosk.id, now);
    const match = await this.recognize(image);
    if (!match) return { outcome: 'unknown' };

    const invitee = await this.repo.findInvitee(
      match.faceIdent,
      open.map((m) => m.id),
    );
    const meeting = open.find((m) => m.id === invitee?.meetingId);
    if (!invitee || !meeting) return { outcome: 'not_invited' };

    return this.checkIn(
      { ...kiosk, roomId: kiosk.roomId },
      meeting,
      invitee,
      match.score,
      image,
      now,
    );
  }

  private async checkIn(
    kiosk: Kiosk & { roomId: string },
    meeting: KioskMeeting,
    { userId, fullName }: Invitee,
    score: number,
    image: Buffer,
    at: Date,
  ): Promise<ScanResult> {
    const late = await this.lateness(meeting.startTime, at);
    let record = await this.repo.findRecord(meeting.id, userId);
    let createdId: string | null = null;
    if (!record) {
      createdId = await insertAttendanceOnce(this.dataSource, {
        meetingId: meeting.id,
        userId,
        method: 'kiosk',
        at,
        ...late,
      });
      // null: camera vừa ghi người này xong.
      if (!createdId) record = await this.repo.findRecord(meeting.id, userId);
    } else if (!record.isPresent && !record.confirmed) {
      if (await this.repo.markPresent(record.id, { at, ...late })) {
        createdId = record.id;
      } else {
        record = await this.repo.findRecord(meeting.id, userId);
      }
    }

    const event = {
      meetingId: meeting.id,
      userId,
      roomId: kiosk.roomId,
      kioskId: kiosk.id,
      at,
    };
    if (!createdId) {
      if (!record?.isPresent) return { outcome: 'locked' };
      const recordId = record.id;
      await this.bestEffort('cập nhật lần thấy cuối', async () => {
        await this.repo.seenAgain(recordId, at);
        await this.repo.addEvent({
          ...event,
          recordId,
          eventType: 'face_detected',
        });
      });
      return { outcome: 'already', name: fullName, at: record.checkInTime };
    }

    // Từ đây người dự đã được ghi nhận: mọi việc kèm theo lỗi cũng không được báo thất bại.
    const recordId = createdId;
    await this.bestEffort('ghi sự kiện', () =>
      this.repo.addEvent({ ...event, recordId, eventType: 'check_in' }),
    );
    const mediaFileId = await this.bestEffort('lưu ảnh', () =>
      saveEventSnapshot(this.dataSource, this.storage, {
        imageBase64: `data:image/jpeg;base64,${image.toString('base64')}`,
        folder: 'face-profiles/kiosk',
        relatedEntityType: KIOSK_PHOTO_ENTITY,
      }),
    );
    await this.bestEffort('ghi lượt quét', () =>
      this.repo.addScan({
        kioskId: kiosk.id,
        meetingId: meeting.id,
        userId,
        at,
        score,
        mediaFileId: mediaFileId ?? null,
      }),
    );
    await this.bestEffort('báo trang live', () =>
      this.websocket.emitToRoom(
        `meeting:${meeting.id}`,
        'meeting.attendance.updated',
        {
          meetingId: meeting.id,
          userId,
          attendanceStatus: late.isLate ? 'late' : 'present',
          checkInTime: at.toISOString(),
        },
      ),
    );
    return {
      outcome: 'checked_in',
      name: fullName,
      at,
      lateMinutes: late.lateMinutes,
    };
  }

  private async recognize(image: Buffer): Promise<FaceMatch | null> {
    const minScore = Number(
      this.config.get('KIOSK_MIN_MATCH_SCORE', DEFAULT_KIOSK_MIN_MATCH_SCORE),
    );
    try {
      const result = await this.hgvision.searchFace({
        data: image,
        contentType: 'image/jpeg',
        filename: 'kiosk.jpg',
      });
      return pickMatch(result, minScore);
    } catch (e) {
      if (e instanceof HgvisionError && [400, 422].includes(e.status)) {
        return null; // HGVision không đọc được mặt trong ảnh
      }
      this.logger.error(`HGVision không nhận diện được: ${messageOf(e)}`);
      throw kioskError(
        'KIOSK_RECOGNITION_DOWN',
        'Máy chủ nhận diện đang lỗi. Hãy báo chủ trì điểm danh giúp',
      );
    }
  }

  /** Cùng công thức và cùng ân hạn với điểm danh camera. */
  private async lateness(start: Date, at: Date) {
    const grace = await getAttendanceLateGraceMinutes(
      this.dataSource.manager,
      this.config,
    );
    const minutes = (at.getTime() - start.getTime()) / 60_000;
    const isLate = minutes > grace;
    return { isLate, lateMinutes: isLate ? Math.round(minutes) : 0 };
  }

  /** Chặn máy lỗi gọi dồn HGVision. Redis hỏng thì cho qua: điểm danh quan trọng hơn. */
  private async assertNotFlooding(kioskId: string, now: Date): Promise<void> {
    const count = await this.bestEffort('đếm lượt quét', async () => {
      const minute = Math.floor(now.getTime() / 60_000);
      const key = `attendance-kiosk:${kioskId}:scans:${minute}`;
      const n = await this.redis.incr(key);
      if (n === 1) await this.redis.expire(key, 60);
      return n;
    });
    if (count && count > KIOSK_MAX_SCANS_PER_MINUTE) {
      throw kioskError('KIOSK_BUSY', 'Máy quét quá nhanh. Đợi một phút');
    }
  }

  private async bestEffort<T>(
    what: string,
    run: () => T | Promise<T>,
  ): Promise<T | undefined> {
    try {
      return await run();
    } catch (e) {
      this.logger.warn(`Máy điểm danh không ${what} được: ${messageOf(e)}`);
      return undefined;
    }
  }
}

const messageOf = (e: unknown) => (e instanceof Error ? e.message : 'unknown');
