import {
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import { HgvisionClient } from './hgvision.client.js';
import type {
  HgvisionCountingLine,
  HgvisionHistoryObject,
} from './hgvision.client.js';
import { HGVISION_CLIENT } from './hgvision.constants.js';
import { cameraNameKey, parseCameraChannelMap } from './hgvision-event.mapper.js';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Khoảng tìm lại object_id quanh thời điểm sự kiện (sự kiện cũ chưa lưu object_id). */
const LOOKUP_WINDOW_SEC = 30;

interface EventRow {
  event_time: Date | string;
  payload_json: Record<string, unknown> | null;
}

/** Thông tin để FE mở video / quỹ đạo của 1 lượt nhận diện. */
export interface EventMediaDto {
  eventId: string;
  /** Tên camera trên HGVision (khoá xem lại video); null = không xác định được. */
  cameraName: string | null;
  eventTime: string;
  firstSeenAt: string;
  lastSeenAt: string;
}

export interface TrajectoryDto {
  objectId: string;
  objectType: string | null;
  cameraName: string;
  /** Khung tham chiếu toạ độ; null = dùng kích thước video. */
  frame: { width: number; height: number } | null;
  /** t = epoch ms. */
  points: Array<{ t: number; x: number; y: number; w: number; h: number }>;
  lines: Array<{
    name: string | null;
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    normalX: number;
    normalY: number;
  }>;
}

const str = (v: unknown): string | null =>
  typeof v === 'string' && v.trim() ? v.trim() : null;
const num = (v: unknown): number => (Number.isFinite(Number(v)) ? Number(v) : 0);
/** HGVision nhận cả giây lẫn ms; > 10^11 coi là ms. */
const toMs = (ts: number): number => (ts > 1e11 ? ts : ts * 1000);

/**
 * Media của 1 lượt nhận diện HGVision cho trang Lịch sử di chuyển: tên camera để xem lại
 * video và quỹ đạo đối tượng. Client chỉ gửi eventId — tên camera / object_id luôn đọc từ DB
 * (cùng nguyên tắc ảnh snapshot), không nhận tham số tự do từ FE.
 */
@Injectable()
export class HgvisionEventMediaService {
  private readonly logger = new Logger(HgvisionEventMediaService.name);

  constructor(
    @Inject(HGVISION_CLIENT) private readonly client: HgvisionClient,
    private readonly dataSource: DataSource,
  ) {}

  async getMedia(eventId: string): Promise<EventMediaDto> {
    const { row, payload } = await this.loadEvent(eventId);
    const eventTime = new Date(row.event_time).toISOString();
    return {
      eventId,
      cameraName: await this.resolveCameraName(payload),
      eventTime,
      firstSeenAt: str(payload.firstSeenAt) ?? eventTime,
      lastSeenAt: str(payload.lastSeenAt) ?? eventTime,
    };
  }

  async getTrajectory(eventId: string): Promise<TrajectoryDto> {
    const { row, payload } = await this.loadEvent(eventId);
    const cameraName = await this.resolveCameraName(payload);
    if (!cameraName) {
      throw new NotFoundException({
        code: 'TRAJECTORY_NOT_FOUND',
        message: 'Không xác định được camera HGVision của sự kiện này.',
      });
    }
    const objectId =
      str(payload.hgObjectId) ??
      (await this.lookupObjectId(
        eventId,
        cameraName,
        new Date(row.event_time).getTime(),
        str(payload.szUid),
      ));
    if (!objectId) {
      throw new NotFoundException({
        code: 'TRAJECTORY_NOT_FOUND',
        message: 'Không tìm thấy đối tượng tương ứng trên HGVision.',
      });
    }

    const raw = await this.client.getObjectTrajectory(objectId, cameraName);
    const points = (Array.isArray(raw?.points) ? raw.points : [])
      .filter((p) => p && Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y)))
      .map((p) => ({
        t: toMs(num(p.timestamp)),
        x: num(p.x),
        y: num(p.y),
        w: num(p.w),
        h: num(p.h),
      }))
      .sort((a, b) => a.t - b.t);
    if (points.length === 0) {
      throw new NotFoundException({
        code: 'TRAJECTORY_NOT_FOUND',
        message: 'HGVision không có dữ liệu quỹ đạo cho đối tượng này.',
      });
    }
    const lines: HgvisionCountingLine[] = Array.isArray(raw?.lines)
      ? raw.lines
      : [];
    const withFrame = lines.find(
      (l) => num(l.camera_width) > 0 && num(l.camera_height) > 0,
    );
    return {
      objectId,
      objectType: str(raw?.object_type),
      cameraName,
      frame: withFrame
        ? {
            width: num(withFrame.camera_width),
            height: num(withFrame.camera_height),
          }
        : null,
      points,
      lines: lines.map((l) => ({
        name: str(l.line_name),
        x1: num(l.x1),
        y1: num(l.y1),
        x2: num(l.x2),
        y2: num(l.y2),
        normalX: num(l.normal_x),
        normalY: num(l.normal_y),
      })),
    };
  }

  private async loadEvent(
    eventId: string,
  ): Promise<{ row: EventRow; payload: Record<string, unknown> }> {
    const rows: EventRow[] = UUID_RE.test(eventId)
      ? await this.dataSource.query(
          `SELECT event_time, payload_json FROM iot_device_events WHERE id = $1 LIMIT 1`,
          [eventId],
        )
      : [];
    const row = rows[0];
    if (!row) {
      throw new NotFoundException({
        code: 'DEVICE_EVENT_NOT_FOUND',
        message: 'Sự kiện không tồn tại.',
      });
    }
    const payload =
      row.payload_json && typeof row.payload_json === 'object'
        ? row.payload_json
        : {};
    return { row, payload };
  }

  /** payload.cameraName (sự kiện mới) → đảo `hgvision.camera_channel_map` theo channelId. */
  private async resolveCameraName(
    payload: Record<string, unknown>,
  ): Promise<string | null> {
    const direct = str(payload.cameraName);
    if (direct) return direct;
    const channel = payload.channelId;
    if (channel === undefined || channel === null || channel === '') return null;
    const rows: Array<{ config_json: unknown }> = await this.dataSource.query(
      `SELECT config_json FROM system_configs
        WHERE config_key = 'hgvision.camera_channel_map' AND is_active = true LIMIT 1`,
    );
    const map = parseCameraChannelMap(rows[0]?.config_json);
    const names = Object.entries(map)
      .filter(([, ch]) => String(ch) === String(channel))
      .map(([name]) => name);
    // Nhiều alias cùng 1 kênh (khác dấu) vẫn là 1 camera; khác hẳn nhau thì không đoán.
    const keys = new Set(names.map(cameraNameKey));
    return keys.size === 1 ? names[0] : null;
  }

  /**
   * Sự kiện ghi trước khi lưu object_id: tìm lại trong lịch sử HGVision cùng camera, cùng
   * định danh khuôn mặt (nếu có), gần thời điểm nhất. Tìm được thì lưu vào payload để lần
   * sau không phải tra lại.
   */
  private async lookupObjectId(
    eventId: string,
    cameraName: string,
    eventMs: number,
    faceIdent: string | null,
  ): Promise<string | null> {
    const center = Math.floor(eventMs / 1000);
    let candidates: HgvisionHistoryObject[] = [];
    try {
      const page = await this.client.searchHistory({
        startTime: center - LOOKUP_WINDOW_SEC,
        endTime: center + LOOKUP_WINDOW_SEC,
        cameraIds: [cameraName],
        ...(faceIdent ? { faceIdent } : { hasFace: true }),
        pageSize: 50,
      });
      candidates = Array.isArray(page?.data) ? page.data : [];
    } catch (e) {
      this.logger.warn(
        `Tra object_id HGVision cho event ${eventId} lỗi: ${e instanceof Error ? e.message : 'unknown'}`,
      );
      return null;
    }
    const key = cameraNameKey(cameraName);
    const best = candidates
      .filter((o) => o?.object_id && cameraNameKey(o.camera_id ?? '') === key)
      .filter((o) => !faceIdent || o.face_ident_text?.trim() === faceIdent)
      .map((o) => ({
        id: o.object_id,
        gap: Math.abs((o.first_timestamp ?? o.last_timestamp ?? 0) - center),
      }))
      .sort((a, b) => a.gap - b.gap)[0];
    if (!best) return null;
    // Người lạ (không định danh) chỉ nhận khi khớp gần như đúng thời điểm.
    if (!faceIdent && best.gap > 3) return null;
    await this.dataSource
      .query(
        `UPDATE iot_device_events
            SET payload_json = COALESCE(payload_json, '{}'::jsonb) || jsonb_build_object('hgObjectId', $2::text)
          WHERE id = $1`,
        [eventId, best.id],
      )
      .catch(() => undefined);
    return best.id;
  }
}
