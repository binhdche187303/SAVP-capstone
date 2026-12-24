import { returnedRows } from '../../common/utils/pg-result.util.js';
import {
  Optional,
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { readFile } from 'node:fs/promises';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { IVSS_EVENT_HANDLER } from '../../common/ports/ivss-event-hook.js';
import type { IvssEventHandlerPort } from '../../common/ports/ivss-event-hook.js';
import { VEHICLE_EVENT_HANDLER } from '../../common/ports/vehicle-event-hook.js';
import type { VehicleEventHandlerPort } from '../../common/ports/vehicle-event-hook.js';
import { HgvisionClient } from './hgvision.client.js';
import type { HgvisionHistoryObject } from './hgvision.client.js';
import {
  headingFromTrajectory,
  readsRearPlateOnly,
  type VehicleHeading,
} from '../anpr/utils/vehicle-heading.js';
import { HGVISION_CLIENT } from './hgvision.constants.js';
import { PersonWatchlistCheckService } from '../alerts/services/person-watchlist-check.service.js';
import { FACE_MAPPING_SOURCE } from './hgvision-face-sync.service.js';
import { STRANGER_IDENT_PREFIX } from './hgvision-person-blacklist-sync.service.js';
import {
  parseCameraChannelMap,
  resolveCameraChannel,
  toIvssFaceEvent,
  toVehicleEvent,
} from './hgvision-event.mapper.js';

interface ConfigRow {
  config_json: unknown;
}

/** Lùi cửa sổ poll để không lỡ sự kiện HGVision ghi trễ; trùng lặp lọc bằng object_id. */
const POLL_OVERLAP_SEC = 30;
/**
 * Quét bù: HGVision gắn face_ident_text / lp_text SAU khi đã ghi object (định danh muộn).
 * Poll chính chỉ lùi 30s nên object đó không bao giờ được lấy lại kèm tên ⇒ mất khỏi
 * hành trình. Mỗi RECONCILE_INTERVAL_MS quét lại RECONCILE_WINDOW_SEC gần nhất; seenKey
 * chứa định danh nên chỉ object VỪA được định danh mới đi tiếp.
 */
const DEFAULT_RECONCILE_INTERVAL_MS = 60_000;
const DEFAULT_RECONCILE_WINDOW_SEC = 900;
const PAGE_SIZE = 100;
/** Chặn vòng lặp phân trang khi backlog quá lớn (vd sau khi BE tắt lâu). */
const MAX_PAGES_PER_TICK = 100;
/** Độ dài 1 đoạn quét khi còn backlog (5 phút ≪ 10.000 object/đoạn). */
const SLICE_SEC = 300;
const MAX_SLICES_PER_TICK = 12;

/**
 * HgvisionPollerService — HGVision không có webhook nên BE tự poll GET /api/history
 * mỗi HGVISION_POLL_INTERVAL_MS rồi chia sự kiện:
 * - khuôn mặt → IvssFaceEvent → IVSS_EVENT_HANDLER (cùng pipeline presence với IVSS bridge);
 * - biển số (lp_text) → VehicleEvent → VEHICLE_EVENT_HANDLER (cùng pipeline ANPR với webhook IVSS).
 *
 * Chỉ chạy khi CAMERA_PROVIDER=hgvision (mặc định 'ivss' ⇒ không làm gì).
 * Cursor giữ trong bộ nhớ: khởi động lại thì bắt đầu từ "bây giờ − overlap"
 * (không backfill lịch sử cũ); handler vẫn có dedupe riêng theo channel+person.
 */
@Injectable()
export class HgvisionPollerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(HgvisionPollerService.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private cursorSec = 0;
  private readonly seen = new Map<string, number>();
  private lastReconcileAt = 0;
  private reconcileIntervalMs = DEFAULT_RECONCILE_INTERVAL_MS;
  private reconcileWindowSec = DEFAULT_RECONCILE_WINDOW_SEC;

  /** Tên camera không khớp thiết bị nào → thời điểm được thử lại (ms). */
  private readonly unmappedCameras = new Map<string, number>();

  constructor(
    @Inject(HGVISION_CLIENT) private readonly client: HgvisionClient,
    @Inject(IVSS_EVENT_HANDLER) private readonly handler: IvssEventHandlerPort,
    @Inject(VEHICLE_EVENT_HANDLER)
    private readonly vehicleHandler: VehicleEventHandlerPort,
    private readonly dataSource: DataSource,
    private readonly config: ConfigService,
    @Optional() private readonly watchlist?: PersonWatchlistCheckService,
  ) {}

  onModuleInit(): void {
    if (this.config.get<string>('CAMERA_PROVIDER', 'ivss') !== 'hgvision') {
      return;
    }
    const intervalMs = this.config.get<number>(
      'HGVISION_POLL_INTERVAL_MS',
      5000,
    );
    const lookbackSec = Number(
      this.config.get<number>('HGVISION_POLL_LOOKBACK_SEC', 43200),
    );
    this.cursorSec =
      Math.floor(Date.now() / 1000) -
      (Number.isFinite(lookbackSec) && lookbackSec > 0 ? lookbackSec : 43200);
    const recInterval = Number(
      this.config.get<number>(
        'HGVISION_RECONCILE_INTERVAL_MS',
        DEFAULT_RECONCILE_INTERVAL_MS,
      ),
    );
    const recWindow = Number(
      this.config.get<number>(
        'HGVISION_RECONCILE_WINDOW_SEC',
        DEFAULT_RECONCILE_WINDOW_SEC,
      ),
    );
    // 0 = tắt quét bù.
    this.reconcileIntervalMs = Number.isFinite(recInterval) ? recInterval : DEFAULT_RECONCILE_INTERVAL_MS;
    this.reconcileWindowSec =
      Number.isFinite(recWindow) && recWindow > 0 ? recWindow : DEFAULT_RECONCILE_WINDOW_SEC;
    this.lastReconcileAt = Date.now();
    this.timer = setInterval(() => void this.tick(), intervalMs);
    this.logger.log(`HGVision poller bật (mỗi ${intervalMs}ms).`);
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Một lượt poll. Public để test; tick chồng nhau (HGVision chậm) thì bỏ lượt sau. */
  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.pollOnce();
      if (
        this.reconcileIntervalMs > 0 &&
        Date.now() - this.lastReconcileAt >= this.reconcileIntervalMs
      ) {
        this.lastReconcileAt = Date.now();
        const nowSec = Math.floor(Date.now() / 1000);
        await this.scanWindow(nowSec - this.reconcileWindowSec, nowSec);
      }
    } catch (e) {
      this.logger.warn(
        `HGVision poll lỗi: ${e instanceof Error ? e.message : 'unknown'}`,
      );
    } finally {
      this.running = false;
    }
  }

  /**
   * Quét [cursor, now] theo từng đoạn SLICE_SEC, từ CŨ tới MỚI. HGVision trả bản ghi MỚI
   * nhất trước và poller chỉ đọc tối đa MAX_PAGES_PER_TICK trang/lần; trước đây quét cả
   * cửa sổ một lần rồi nhảy cursor tới "bây giờ" ⇒ backlog lớn (khởi động lại, lookback
   * 12–24h) mất hết phần cũ. Mỗi lượt tối đa MAX_SLICES_PER_TICK đoạn.
   */
  private async pollOnce(): Promise<void> {
    for (let i = 0; i < MAX_SLICES_PER_TICK; i++) {
      const nowSec = Math.floor(Date.now() / 1000);
      const startTime = this.cursorSec;
      const endTime = Math.min(nowSec, startTime + SLICE_SEC);
      const maxTs = await this.scanWindow(startTime, endTime);
      const caughtUp = endTime >= nowSec;

      // Còn backlog: nhảy tới cuối đoạn. Đã bắt kịp: theo timestamp lớn nhất như cũ.
      // Luôn chừa overlap cho sự kiện ghi trễ.
      this.cursorSec = Math.max(
        startTime,
        (caughtUp ? Math.min(maxTs, nowSec) : endTime) - POLL_OVERLAP_SEC,
      );
      this.evictSeen();
      if (caughtUp) break;
    }
  }

  /** Lấy mọi object trong [startTime, endTime] và xử lý object chưa thấy. Trả timestamp lớn nhất. */
  private async scanWindow(startTime: number, endTime: number): Promise<number> {
    const cameraMap = await this.getCameraChannelMap();
    let maxTs = startTime;

    for (let page = 1; page <= MAX_PAGES_PER_TICK; page++) {
      const res = await this.client.searchHistory({
        startTime,
        endTime,
        page,
        pageSize: PAGE_SIZE,
      });

      for (const obj of res.data ?? []) {
        const ts = obj.first_timestamp ?? obj.last_timestamp ?? 0;
        if (ts > maxTs) maxTs = ts;
        await this.processObject(obj, cameraMap);
      }

      // Dùng page_size server THỰC trả về (server có thể tự giới hạn < PAGE_SIZE).
      const served = res.page_size || PAGE_SIZE;
      if (!res.data?.length || page * served >= (res.total ?? 0)) break;
    }
    return maxTs;
  }

  private async processObject(
    obj: HgvisionHistoryObject,
    cameraMap: Record<string, number>,
  ): Promise<void> {
    const seenKey = `${obj.object_id}:${obj.face_ident_text?.trim() ?? ''}:${obj.lp_text?.trim() ?? ''}`;
    if (this.seen.has(seenKey)) return;
    this.seen.set(seenKey, Date.now());

    const replay =
      this.config.get<string>('HGVISION_REPLAY_HISTORY_ENABLED', 'false') ===
      'true';
    await this.ensureCameraChannel(obj.camera_id, cameraMap);
    const faceEvt = toIvssFaceEvent(obj, cameraMap);
    if (faceEvt) {
      if (replay) faceEvt.allowHistorical = true;
      // Luôn giữ đường dẫn ảnh HGVision: người không nhận diện (không tải ảnh về) vẫn xem
      // được ảnh qua BE proxy, như sự kiện xe.
      faceEvt.remoteImagePath =
        obj.face_image_path || obj.object_image_path || undefined;
      faceEvt.remoteObjectImagePath = obj.object_image_path || undefined;
      // Chỉ tải ảnh về lưu cho người camera nhận ra. Người lạ (kể cả khi bật
      // STRANGER_CAPTURE_ENABLED) chỉ giữ đường dẫn ảnh HGVision ở trên — không tốn ổ đĩa;
      // khi đưa vào danh sách theo dõi mới tải ảnh về làm bằng chứng.
      if (
        faceEvt.personUid &&
        (obj.face_image_path || obj.object_image_path)
      ) {
        faceEvt.imageBase64 = await this.loadFaceImage(obj);
      }
      await this.dispatch(obj, () => this.handler.onFaceEvent(faceEvt));
      // Không có FaceGate: camera nhận ra người trong danh sách giám sát → cảnh báo.
      void this.checkWatchlist(obj, faceEvt.channelId);
    }
    const vehicleEvt = toVehicleEvent(obj, cameraMap);
    if (vehicleEvt) {
      // Mặc định chỉ lưu đường dẫn ảnh (xem qua BE proxy) — tránh đầy ổ đĩa.
      vehicleEvt.remoteImagePath = obj.object_image_path || undefined;
      vehicleEvt.remotePlateImagePath = obj.lp_image_path || undefined;
      if (replay) vehicleEvt.allowHistorical = true;
      vehicleEvt.hgObjectId = obj.object_id;
      vehicleEvt.readHeading = () => this.readHeading(obj);
      // Biển nằm trong control-list → tải ảnh về lưu làm bằng chứng (HGVision có thể xóa ảnh cũ).
      if (await this.isControlListed(vehicleEvt.plateNumber)) {
        vehicleEvt.imageBase64 = await this.loadVehicleImage(obj);
      }
      await this.dispatch(obj, () =>
        this.vehicleHandler.onVehicleEvent(vehicleEvt),
      );
    }
  }

  /** Hướng đi của xe so với camera; quỹ đạo thiếu hoặc lỗi → null, job thử lại sau. */
  private async readHeading(
    obj: HgvisionHistoryObject,
  ): Promise<VehicleHeading | null> {
    if (readsRearPlateOnly(obj.object_type)) return 'away';
    try {
      const t = await this.client.getObjectTrajectory(
        obj.object_id,
        obj.camera_id,
      );
      return headingFromTrajectory(t?.points);
    } catch {
      return null;
    }
  }

  /**
   * Ảnh toàn cảnh xe (object_image_path), thiếu thì lấy ảnh cắt biển (lp_image_path).
   * Tải lỗi → bỏ ảnh, sự kiện vẫn được ghi.
   */
  private async loadVehicleImage(
    obj: HgvisionHistoryObject,
  ): Promise<string | undefined> {
    const path = obj.object_image_path || obj.lp_image_path;
    if (!path) return undefined;
    try {
      return await this.client.fetchImageBase64(path);
    } catch (e) {
      this.logger.warn(
        `HGVision tải ảnh ${obj.object_id} lỗi: ${
          e instanceof Error ? e.message : 'unknown'
        }`,
      );
      if (path.startsWith('/')) {
        try {
          return (await readFile(path)).toString('base64');
        } catch {
          // file ảnh cục bộ không đọc được → bỏ qua ảnh
        }
      }
      return undefined;
    }
  }

  /** Tải ảnh khuôn mặt để IVSS ingestion lưu snapshot cho màn hình truy vết. */
  private async loadFaceImage(
    obj: HgvisionHistoryObject,
  ): Promise<string | undefined> {
    const imagePath = obj.face_image_path || obj.object_image_path;
    if (!imagePath) return undefined;
    try {
      return await this.client.fetchImageBase64(imagePath);
    } catch (e) {
      // HGVision may deny /api/media/images to OAuth clients. When both services
      // run on the same host, use the absolute path returned by its history API.
      if (imagePath.startsWith('/')) {
        try {
          return (await readFile(imagePath)).toString('base64');
        } catch {
          // Keep the original warning below when the local file is unavailable.
        }
      }
      this.logger.warn(
        `HGVision tải ảnh khuôn mặt ${obj.object_id} lỗi: ${
          e instanceof Error ? e.message : 'unknown'
        }`,
      );
      return undefined;
    }
  }

  /** Biển đang active trong vehicle_control_list (blocklist/watchlist). Lỗi DB → coi như không. */
  /**
   * `WL-<id>` = người ngoài SAVP đã đẩy lên → tra thẳng hồ sơ; còn lại = mã NV/SV →
   * user qua mapping khuôn mặt HGVision. NotThrow (service cảnh báo tự nuốt lỗi).
   */
  private async checkWatchlist(
    obj: HgvisionHistoryObject,
    channelId: number,
  ): Promise<void> {
    const ident = obj.face_ident_text?.trim();
    if (!ident || !this.watchlist) return;
    try {
      const ts = obj.first_timestamp ?? obj.last_timestamp;
      const location = {
        channelId,
        cameraName: obj.camera_id ?? null,
        eventTime: ts ? new Date(ts * 1000).toISOString() : null,
      };
      if (ident.startsWith(STRANGER_IDENT_PREFIX)) {
        await this.watchlist.checkPersonControlEntry(
          ident.slice(STRANGER_IDENT_PREFIX.length),
          location,
        );
        return;
      }
      const rows: Array<{ user_id: string }> =
        await this.dataSource.manager.query(
          `SELECT user_id FROM device_user_mappings
          WHERE device_person_id = $1 AND deleted_at IS NULL
            AND metadata_json->>'source' = $2 AND user_id IS NOT NULL
          LIMIT 1`,
          [ident, FACE_MAPPING_SOURCE],
        );
      if (rows[0]) {
        await this.watchlist.checkPersonWatchlist(rows[0].user_id, location);
      }
    } catch (e) {
      this.logger.warn(
        `Kiểm tra danh sách giám sát (${ident}) lỗi: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  private async isControlListed(plateNumber: string): Promise<boolean> {
    try {
      const rows: unknown[] = await this.dataSource.manager.query(
        `SELECT 1 FROM vehicle_control_list
         WHERE plate_number = $1 AND active = true AND deleted_at IS NULL LIMIT 1`,
        [plateNumber],
      );
      return rows.length > 0;
    } catch {
      return false;
    }
  }

  /** Handler lỗi không làm dừng lượt poll. SEC-01: chỉ log metadata. */
  private async dispatch(
    obj: HgvisionHistoryObject,
    run: () => Promise<void>,
  ): Promise<void> {
    try {
      await run();
    } catch (e) {
      this.logger.warn(
        `HGVision event ${obj.object_id} xử lý lỗi (camera=${obj.camera_id}): ${
          e instanceof Error ? e.message : 'unknown'
        }`,
      );
    }
  }

  private evictSeen(): void {
    // Giữ đủ lâu để lượt quét bù không xử lý lại object đã thấy.
    const ttlMs =
      (Math.max(POLL_OVERLAP_SEC, this.reconcileWindowSec) + 120) * 1000;
    const cutoff = Date.now() - ttlMs;
    for (const [id, at] of this.seen) {
      if (at < cutoff) this.seen.delete(id);
    }
  }

  /**
   * Camera HGVision chưa có kênh trong hgvision.camera_channel_map thì mọi sự kiện của nó bị bỏ
   * (camera tạo bằng migration/nhập tay không qua luồng đăng ký). Nếu tên camera khớp một thiết bị
   * đã khai báo (metadata camera_name / mã / tên thiết bị) ⇒ cấp kênh mới và gắn kênh vào phòng
   * (channel_room_map) hoặc khu vực (channel_presence_zone_map) của thiết bị. Không khớp ⇒ nhớ
   * 10 phút để không truy vấn lại mỗi sự kiện.
   */
  private async ensureCameraChannel(
    name: string | undefined,
    cameraMap: Record<string, number>,
  ): Promise<void> {
    const camName = name?.trim();
    if (!camName || resolveCameraChannel(camName, cameraMap) !== undefined) return;
    const missUntil = this.unmappedCameras.get(camName);
    if (missUntil && missUntil > Date.now()) return;
    try {
      const devices: Array<{ room_id: string | null; zone_id: string | null }> =
        await this.dataSource.manager.query(
          `SELECT d.room_id, d.zone_id FROM iot_devices d
            WHERE d.device_type NOT IN ('ivss_bridge', 'hgvision_bridge')
              AND (lower(trim($1)) IN (lower(trim(d.metadata_json->>'camera_name')),
                                       lower(trim(d.device_code)), lower(trim(d.device_name)))
                OR lower(trim($2)) IN (lower(trim(d.metadata_json->>'camera_name')),
                                       lower(trim(d.device_code)), lower(trim(d.device_name))))
            ORDER BY (lower(trim(d.metadata_json->>'camera_name')) IN (lower(trim($1)), lower(trim($2)))) DESC NULLS LAST,
                     d.created_at
            LIMIT 1`,
          // Tên tiếng Việt có thể lưu dạng Unicode dựng sẵn (NFC) hoặc tổ hợp (NFD) — thử cả hai.
          [camName.normalize('NFC'), camName.normalize('NFD')],
        );
      const dev = devices[0];
      if (!dev) {
        if (!this.unmappedCameras.has(camName)) {
          // Chỉ báo lần đầu: camera có trên HGVision nhưng SAVP chưa khai báo ⇒ sự kiện bị bỏ.
          this.logger.warn(
            `HGVision: camera "${camName}" chưa có kênh và không khớp thiết bị nào trên SAVP — bỏ sự kiện. Khai báo thiết bị với tên camera HGVision này để nhận dữ liệu.`,
          );
        }
        this.unmappedCameras.set(camName, Date.now() + 10 * 60_000);
        return;
      }
      const fresh = await this.getCameraChannelMap();
      let channel = resolveCameraChannel(camName, fresh);
      if (channel === undefined) {
        // Kênh mới không được trùng kênh đang dùng ở bất kỳ map kênh nào (IVSS cũng cấp kênh số).
        const keyRows: Array<{ ch: string }> = await this.dataSource.manager.query(
          `SELECT e.key AS ch FROM system_configs s, jsonb_each(s.config_json) e
            WHERE s.config_key IN ('ivss.channel_room_map', 'ivss.channel_presence_zone_map',
                                   'ivss.channel_zone_map', 'ivss.channel_direction_map')
              AND jsonb_typeof(s.config_json) = 'object'`,
        );
        const used = [
          ...Object.values(fresh),
          ...keyRows.map((r) => Number(r.ch)),
        ].filter((n) => Number.isFinite(n));
        channel = Math.max(100, ...used) + 1;
        fresh[camName] = channel;
        await this.writeConfig('hgvision.camera_channel_map', fresh, 'hgvision');
        const target = dev.room_id
          ? { key: 'ivss.channel_room_map', id: dev.room_id }
          : dev.zone_id
            ? { key: 'ivss.channel_presence_zone_map', id: dev.zone_id }
            : null;
        if (target) {
          const rows: ConfigRow[] = await this.dataSource.manager.query(
            `SELECT config_json FROM system_configs WHERE config_key = $1 AND is_active = true LIMIT 1`,
            [target.key],
          );
          const cur = rows[0]?.config_json;
          const json =
            cur && typeof cur === 'object' && !Array.isArray(cur)
              ? { ...(cur as Record<string, unknown>) }
              : {};
          if (!(String(channel) in json)) {
            json[String(channel)] = target.id;
            await this.writeConfig(target.key, json, 'ivss');
          }
        }
        this.logger.log(
          `HGVision: cấp kênh ${channel} cho camera "${camName}"${target ? ` (${target.key})` : ''}.`,
        );
      }
      cameraMap[camName] = channel;
    } catch (e) {
      this.unmappedCameras.set(camName, Date.now() + 60_000);
      this.logger.warn(
        `HGVision: cấp kênh camera "${camName}" lỗi: ${e instanceof Error ? e.message : 'unknown'}`,
      );
    }
  }

  private async writeConfig(key: string, json: Record<string, unknown>, group: string): Promise<void> {
    const updated = returnedRows(await this.dataSource.manager.query(
      `UPDATE system_configs SET config_json = $2::jsonb, is_active = true, updated_at = NOW()
        WHERE config_key = $1 RETURNING config_key`,
      [key, JSON.stringify(json)],
    ));
    if (!updated.length) {
      await this.dataSource.manager.query(
        `INSERT INTO system_configs (config_key, config_group, config_json, is_active)
         VALUES ($1, $3, $2::jsonb, true)`,
        [key, JSON.stringify(json), group],
      );
    }
  }

  private async getCameraChannelMap(): Promise<Record<string, number>> {
    const rows: ConfigRow[] = await this.dataSource.manager.query(
      `SELECT config_json FROM system_configs
       WHERE config_key = 'hgvision.camera_channel_map' AND is_active = true LIMIT 1`,
    );
    return parseCameraChannelMap(rows[0]?.config_json);
  }
}
