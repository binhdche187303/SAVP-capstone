import type { CreateHgCameraDto } from './dto/create-hg-camera.dto.js';
import {
  BadGatewayException,
  BadRequestException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import {
  HgvisionCamera,
  HgvisionCameraHealth,
  HgvisionClient,
  HgvisionError,
  HgvisionOnvifCredentials,
  HgvisionOnvifUrls,
  MediaSource,
} from './hgvision.client.js';
import { HGVISION_CLIENT } from './hgvision.constants.js';

/** Prefix toàn cục của BE (main.ts) — playlist HLS trả về dùng path tuyệt đối trên BE. */
const API_PREFIX = '/api/v1';
const LIST_TTL_MS = 5_000;
const STATIC_TTL_MS = 60_000;
const RETENTION_TTL_MS = 10 * 60_000;
/** Nhìn lại tối đa 90 ngày để tìm video cũ nhất. */
const RETENTION_LOOKBACK_MS = 90 * 24 * 3600_000;
/** Khoảng tìm xem lại tối đa (giống nút "1 ngày" trên HGVision). */
export const PLAYBACK_MAX_WINDOW_MS = 24 * 3600_000;
/** Tải MP4 tối đa 1 giờ: HGVision ghép file khi tải, khoảng dài rất nặng. */
export const PLAYBACK_MAX_DOWNLOAD_MS = 3600_000;
const PLAYBACK_DOWNLOAD_TIMEOUT_MS = 10 * 60_000;
/** Đoạn video live giữ lại ngắn để nhiều người cùng xem một camera chỉ tải từ HGVision một lần. */
const LIVE_SEGMENT_TTL_MS = 10_000;
const LIVE_SEGMENT_MAX_ENTRIES = 60;
const LIVE_SEGMENT_MAX_BYTES = 100 * 1024 * 1024;

interface HgSegment {
  start_ms: number;
  end_ms: number;
  thumb_url?: string;
  file_url?: string;
}

export interface PlaybackRecordings {
  camera: string;
  fromMs: number;
  toMs: number;
  /** Các khoảng liên tục có ghi hình (đã cắt theo khoảng tìm). */
  ranges: { startMs: number; endMs: number }[];
  /** Từng đoạn ghi; thumbUrl là path trên BE (đã gồm /api/v1), cần Bearer token. */
  segments: { startMs: number; endMs: number; thumbUrl: string | null }[];
}

export interface CameraOverviewItem {
  /** Tên camera trên HGVision — khoá gọi live/snapshot/playback, KHÔNG đổi. */
  name: string;
  /** Tên thiết bị do quản trị đặt ở Quản lý thiết bị (iot_devices.device_name); null nếu chưa có. */
  displayName: string | null;
  /** Phòng phục vụ thêm (điểm danh) — tên phòng. */
  servedRoomNames: string[];
  index: number | null;
  group: string | null;
  /** Khu vực SAVP của camera (gán ở thiết bị hoặc qua ánh xạ camera → kênh → khu vực); null nếu chưa gán. */
  zoneId: string | null;
  zoneName: string | null;
  /** Tòa nhà / nhóm gốc chứa khu vực (vd: "Tòa A", "Tòa B", "Cổng"); null nếu chưa gán. */
  building: string | null;
  /** Phòng gán cho camera (nếu kiêm giám sát phòng họp/phòng học); null nếu chỉ theo dõi khu vực. */
  roomId: string | null;
  roomName: string | null;
  /** Nhãn vai trò/phạm vi quan sát (vd: "Phòng họp 103", "Hành lang", "Cổng"). */
  tags: string[];
  status: 'online' | 'offline';
  usingAi: boolean;
  usingFace: boolean;
  usingPlate: boolean;
  usingRecord: boolean;
  fps: number | null;
  /** Toạ độ camera trên HGVision (nút Bản đồ); null nếu chưa khai. */
  latitude: number | null;
  longitude: number | null;
  health: {
    level: string | null;
    reasons: string[];
    fps: number | null;
    fpsExpected: number | null;
    bitrateKbps: number | null;
    latencyMs: number | null;
    disconnects24h: number | null;
    updatedAt: string | null;
  } | null;
  /** Path trên BE (đã gồm /api/v1) để FE phát HLS qua proxy; null nếu camera không có live. */
  liveUrl: string | null;
}

export interface LiveMediaFile {
  status: number;
  contentType: string;
  body: Buffer;
}

interface LiveSegmentEntry {
  at: number;
  bytes: number;
  value: Promise<LiveMediaFile>;
}

export interface HgvisionConnectionStatus {
  configured: boolean;
  reachable: boolean;
  baseUrl: string;
  scopes: string[];
  writeEnabled: boolean;
  error: string | null;
}

/**
 * HgvisionCameraService — lớp đọc camera HGVision cho FE (trang camera bảo vệ, trạng thái
 * camera). Cache ngắn để nhiều FE mở cùng lúc không dội HGVision. Tài khoản/RTSP camera đã
 * được client lọc bỏ (SEC-01). Lỗi HGVision được đổi sang HTTP rõ nghĩa: mất kết nối → 503.
 */
@Injectable()
export class HgvisionCameraService {
  private readonly logger = new Logger(HgvisionCameraService.name);
  private readonly cache = new Map<
    string,
    { at: number; value: Promise<unknown> }
  >();

  constructor(
    @Inject(HGVISION_CLIENT) private readonly client: HgvisionClient,
    private readonly config: ConfigService,
    @Optional() private readonly dataSource?: DataSource,
  ) {}

  private zoneCache: {
    at: number;
    value: Promise<Map<string, CameraZone>>;
  } | null = null;

  /**
   * Tên camera HGVision → khu vực SAVP. Ưu tiên khu vực gán trực tiếp cho thiết bị
   * (iot_devices.metadata_json.camera_name, source = hgvision), sau đó tới ánh xạ
   * hgvision.camera_channel_map → ivss.channel_presence_zone_map / ivss.channel_zone_map.
   * Lỗi DB không làm hỏng danh sách camera: trả map rỗng.
   */
  private zoneMap(): Promise<Map<string, CameraZone>> {
    if (this.zoneCache && Date.now() - this.zoneCache.at < STATIC_TTL_MS)
      return this.zoneCache.value;
    const value = this.loadZoneMap().catch((e: unknown) => {
      this.logger.warn(`Không đọc được khu vực camera: ${String(e)}`);
      this.zoneCache = null;
      return new Map<string, CameraZone>();
    });
    this.zoneCache = { at: Date.now(), value };
    return value;
  }

  private async loadZoneMap(): Promise<Map<string, CameraZone>> {
    const out = new Map<string, CameraZone>();
    if (!this.dataSource) return out;
    const q = this.dataSource.manager;
    const configs: { config_key: string; config_json: unknown }[] =
      await q.query(
        `SELECT config_key, config_json FROM system_configs
        WHERE is_active = true AND config_key IN
          ('hgvision.camera_channel_map', 'ivss.channel_presence_zone_map', 'ivss.channel_zone_map')`,
      );
    const cfg = (key: string) =>
      (configs.find((c) => c.config_key === key)?.config_json ?? {}) as Record<
        string,
        unknown
      >;
    const channelZone = {
      ...cfg('ivss.channel_zone_map'),
      ...cfg('ivss.channel_presence_zone_map'),
    };
    const byName = new Map<string, string>();
    for (const [name, channel] of Object.entries(
      cfg('hgvision.camera_channel_map'),
    )) {
      const zoneId = channelZone[String(channel)];
      if (typeof zoneId === 'string' && zoneId)
        byName.set(normName(name), zoneId);
    }
    const devices: {
      camera_name: string;
      zone_id: string | null;
      room_id: string | null;
      room_name: string | null;
      device_name: string | null;
      served_room_names: string[] | null;
      tags: unknown;
    }[] = await q.query(
      `SELECT COALESCE(NULLIF(d.metadata_json->>'camera_name', ''), d.device_code) AS camera_name,
              d.zone_id::text AS zone_id,
              d.room_id::text AS room_id,
              r.room_name AS room_name,
              NULLIF(TRIM(d.device_name), '') AS device_name,
              (SELECT array_agg(sr.room_name ORDER BY sr.room_name) FROM rooms sr
                WHERE sr.deleted_at IS NULL
                  AND jsonb_typeof(d.metadata_json->'served_room_ids') = 'array'
                  AND sr.id::text IN (SELECT jsonb_array_elements_text(d.metadata_json->'served_room_ids'))) AS served_room_names,
              d.metadata_json->'tags' AS tags
         FROM iot_devices d
         LEFT JOIN rooms r ON r.id = d.room_id AND r.deleted_at IS NULL
        WHERE d.device_type IN ('ip_camera', 'security_camera', 'door_camera', 'room_camera', 'anpr_camera', 'face_camera')`,
    );
    const metaByName = new Map<
      string,
      {
        roomId: string | null;
        roomName: string | null;
        tags: string[];
        displayName: string | null;
        servedRoomNames: string[];
      }
    >();
    for (const d of devices) {
      const key = normName(d.camera_name);
      if (!key) continue;
      if (d.zone_id) byName.set(key, d.zone_id);
      const tags = Array.isArray(d.tags)
        ? d.tags.map((t) => String(t).trim()).filter(Boolean)
        : [];
      metaByName.set(key, {
        roomId: d.room_id ?? null,
        roomName: d.room_name ?? null,
        tags,
        displayName: d.device_name ?? null,
        servedRoomNames: d.served_room_names ?? [],
      });
    }
    const zoneInfo = new Map<string, { name: string; building: string | null }>();
    if (byName.size > 0) {
      const zones: { id: string; zone_name: string; building: string | null }[] =
        await q.query(
          `SELECT id::text AS id, zone_name, building FROM zones WHERE deleted_at IS NULL AND id::text = ANY($1)`,
          [[...new Set(byName.values())]],
        );
      for (const z of zones) {
        zoneInfo.set(z.id, { name: z.zone_name, building: z.building ?? null });
      }
    }
    const allKeys = new Set([...byName.keys(), ...metaByName.keys()]);
    for (const key of allKeys) {
      const zId = byName.get(key);
      const zMeta = zId ? zoneInfo.get(zId) : undefined;
      const meta = metaByName.get(key);
      if (zId && zMeta) {
        out.set(key, {
          id: zId,
          name: zMeta.name,
          building: zMeta.building,
          roomId: meta?.roomId ?? null,
          roomName: meta?.roomName ?? null,
          tags: meta?.tags ?? [],
          displayName: meta?.displayName ?? null,
          servedRoomNames: meta?.servedRoomNames ?? [],
        });
      } else if (meta) {
        out.set(key, {
          id: null,
          name: null,
          building: null,
          roomId: meta.roomId,
          roomName: meta.roomName,
          tags: meta.tags,
          displayName: meta.displayName,
          servedRoomNames: meta.servedRoomNames,
        });
      }
    }
    return out;
  }

  private get configured(): boolean {
    return !!(
      this.config.get<string>('HGVISION_BASE_URL') &&
      this.config.get<string>('HGVISION_CLIENT_ID') &&
      this.config.get<string>('HGVISION_CLIENT_SECRET')
    );
  }

  async status(): Promise<HgvisionConnectionStatus> {
    const base: HgvisionConnectionStatus = {
      configured: this.configured,
      reachable: false,
      baseUrl: this.config.get<string>('HGVISION_BASE_URL', ''),
      scopes: [],
      writeEnabled: this.client.writeEnabled,
      error: null,
    };
    if (!base.configured) {
      return {
        ...base,
        error: 'Chưa cấu hình HGVISION_BASE_URL / CLIENT_ID / CLIENT_SECRET',
      };
    }
    try {
      await this.client.ping();
      return {
        ...base,
        reachable: true,
        scopes: [...this.client.grantedScopes],
      };
    } catch (e) {
      return { ...base, error: e instanceof Error ? e.message : 'unknown' };
    }
  }

  async listCameras(): Promise<CameraOverviewItem[]> {
    const [cams, health] = await Promise.all([
      this.cached('cameras', LIST_TTL_MS, () => this.client.listCameras()),
      // Thiếu quyền/endpoint health thì vẫn trả danh sách camera.
      this.cached('health', LIST_TTL_MS, () =>
        this.client.listCamerasHealth(),
      ).catch((e: unknown) => {
        this.logger.warn(`Không lấy được cameras/health: ${String(e)}`);
        return [] as HgvisionCameraHealth[];
      }),
    ]);
    const byName = new Map(health.map((h) => [h.camera_name, h]));
    const zones = await this.zoneMap();
    return cams
      .map((c) =>
        toOverview(
          c,
          byName.get(c.camera_name),
          zones.get(normName(c.camera_name)),
        ),
      )
      .sort((a, b) => (a.index ?? 1e9) - (b.index ?? 1e9));
  }

  /**
   * Thêm camera sang HGVision (thay vì thêm tay trên web HGVision).
   *  - ONVIF: lấy URL RTSP qua /api/onvif/get-urls (đồng thời kiểm tra tài khoản),
   *    tuỳ chọn ép H.264 cho các profile (luồng chính + phụ), rồi tạo camera ONVIF.
   *  - RTSP: dùng URL nhập tay.
   * Lỗi ép H.264 KHÔNG chặn việc thêm camera — trả về `h264` để FE báo người dùng.
   */
  async createCamera(dto: CreateHgCameraDto): Promise<{
    name: string;
    h264: 'ok' | 'already' | 'failed' | 'skipped';
    h264Message?: string;
  }> {
    const name = dto.name.trim();
    const common = {
      camera_name: name,
      ...(dto.group?.trim() ? { camera_group: dto.group.trim() } : {}),
      ...(dto.latitude != null && dto.longitude != null
        ? { latitude: dto.latitude, longitude: dto.longitude }
        : {}),
      using_ai: dto.usingAi ?? true,
      using_face_recognition: (dto.usingAi ?? true) && (dto.usingFace ?? true),
      using_lp_recognition: (dto.usingAi ?? true) && (dto.usingPlate ?? false),
      using_record: dto.usingRecord ?? true,
      is_showing: dto.isShowing ?? true,
    };

    let h264: 'ok' | 'already' | 'failed' | 'skipped' = 'skipped';
    let h264Message: string | undefined;

    if (dto.protocol === 'RTSP') {
      await this.call(() =>
        this.client.createCamera({
          ...common,
          camera_url: (dto.mainUrl ?? '').trim(),
          protocol_type: 'RTSP',
          ...(dto.subUrl?.trim() ? { sub_url: dto.subUrl.trim() } : {}),
          auto_scan_sub_url: true,
        }),
      );
    } else {
      const cred = {
        ip_address: (dto.ip ?? '').trim(),
        port: (dto.port ?? '').trim() || '80',
        username: (dto.username ?? '').trim(),
        password: dto.password ?? '',
      };
      const urls = await this.call(async () => {
        try {
          return await this.client.onvifGetUrls(cred);
        } catch (e) {
          if (
            e instanceof HgvisionError &&
            [400, 404, 502].includes(e.status)
          ) {
            throw new BadGatewayException({
              success: false,
              message:
                'Không kết nối được camera qua ONVIF — kiểm tra IP, cổng ONVIF (thường 80), tài khoản/mật khẩu và camera đã bật ONVIF.',
              error: {
                code: 'HGVISION_ONVIF_FAILED',
                details: { upstreamStatus: e.status },
              },
            });
          }
          throw e;
        }
      });
      const mainUrl = urls?.main_url || urls?.urls?.[0]?.url;
      if (!mainUrl) {
        throw new BadGatewayException({
          code: 'HGVISION_ONVIF_NO_URL',
          message: 'Camera không trả URL luồng qua ONVIF.',
        });
      }
      if (dto.forceH264 ?? true) {
        const r = await this.forceH264(cred, urls);
        h264 = r.status;
        h264Message = r.message;
      }
      await this.call(() =>
        this.client.createCamera({
          ...common,
          protocol_type: 'ONVIF',
          ip_address: cred.ip_address,
          port: '554',
          username: cred.username,
          password: cred.password,
          camera_url: mainUrl,
          ...(urls?.sub_url ? { sub_url: urls.sub_url } : {}),
          auto_scan_sub_url: true,
        }),
      );
    }
    this.cache.delete('cameras');
    this.cache.delete('health');
    this.cache.delete('groups');
    return { name, h264, ...(h264Message ? { h264Message } : {}) };
  }

  /** Đổi codec các profile (tối đa 2: chính + phụ) sang H.264, giữ nguyên độ phân giải/bitrate/FPS. */
  private async forceH264(
    cred: HgvisionOnvifCredentials,
    urls: HgvisionOnvifUrls,
  ): Promise<{ status: 'ok' | 'already' | 'failed'; message?: string }> {
    const tokens = (urls?.urls ?? [])
      .map((u) => u.profile)
      .filter((t): t is string => !!t)
      .slice(0, 2);
    const profiles: (string | undefined)[] = tokens.length
      ? tokens
      : [undefined];
    let changed = 0;
    try {
      for (const token of profiles) {
        const c = { ...cred, ...(token ? { profile_token: token } : {}) };
        const cfg = await this.client.onvifGetConfig(c);
        if (/^h\.?264$/i.test(cfg?.codec ?? '')) continue;
        if (
          !cfg?.image_width ||
          !cfg.image_height ||
          !cfg.bitrate ||
          !cfg.fps
        ) {
          throw new Error('Không đọc được cấu hình encoder');
        }
        await this.client.onvifSetConfig({
          ...c,
          codec: 'H264',
          image_width: cfg.image_width,
          image_height: cfg.image_height,
          bitrate: cfg.bitrate,
          fps: cfg.fps,
        });
        changed += 1;
      }
      return { status: changed ? 'ok' : 'already' };
    } catch (e) {
      this.logger.warn(`Ép H.264 qua ONVIF thất bại: ${(e as Error).message}`);
      return {
        status: 'failed',
        message:
          'Không đổi được codec qua ONVIF — đổi H.264 trên HGVision (Sửa camera → Quét API) hoặc web camera.',
      };
    }
  }

  cameraHealth(name: string) {
    return this.call(() => this.client.getCameraHealth(name));
  }

  cameraLogs(
    name: string,
    q: { limit?: number; beforeId?: number; level?: string },
  ) {
    return this.call(async () => {
      const res = await this.client.getCameraLogs(name, q);
      return {
        ...res,
        items: (res.items ?? []).map((i) => ({
          ...i,
          message: maskUrlCredentials(i.message),
          detail: maskUrlCredentials(i.detail),
        })),
      };
    });
  }

  groups() {
    return this.cached('groups', STATIC_TTL_MS, () => this.client.listGroups());
  }

  resources() {
    return this.cached('resources', LIST_TTL_MS, () =>
      this.client.getResources(),
    );
  }

  /**
   * Video cũ nhất còn lưu của từng camera (HGVision không có API số ngày lưu —
   * suy ra từ dải ghi playback trong RETENTION_LOOKBACK_MS). Cache 10 phút vì nặng.
   */
  recordingRetention(): Promise<
    Array<{ name: string; oldestMs: number | null; latestMs: number | null }>
  > {
    return this.cached('retention', RETENTION_TTL_MS, async () => {
      const cams = await this.client.listCameras();
      const now = Date.now();
      const q = (name: string) =>
        playbackQuery(name, now - RETENTION_LOOKBACK_MS, now);
      const one = async (name: string) => {
        try {
          const res = await this.client.fetchPublicMedia(
            `/api/playback/recordings?${q(name)}`,
          );
          const data = JSON.parse(res.body.toString('utf8')) as unknown;
          const ranges = Array.isArray(data)
            ? (data as Array<{ start_ms?: number; end_ms?: number }>)
            : [];
          const starts = ranges
            .map((r) => Number(r.start_ms))
            .filter(Number.isFinite);
          const ends = ranges
            .map((r) => Number(r.end_ms))
            .filter(Number.isFinite);
          return {
            name,
            oldestMs: starts.length ? Math.min(...starts) : null,
            latestMs: ends.length ? Math.max(...ends) : null,
          };
        } catch {
          return { name, oldestMs: null, latestMs: null };
        }
      };
      const out: Array<{
        name: string;
        oldestMs: number | null;
        latestMs: number | null;
      }> = [];
      const names = cams.map((c) => c.camera_name);
      for (let i = 0; i < names.length; i += 4) {
        out.push(...(await Promise.all(names.slice(i, i + 4).map(one))));
      }
      return out;
    });
  }

  /**
   * Cấu hình luồng RTSP hiện có của camera trên HGVision, tách thành các ô của form "Cấu hình RTSP
   * Stream" để mở lên thấy đúng cấu hình cũ. KHÔNG trả mật khẩu (chỉ báo đã có hay chưa).
   */
  async cameraStreamConfig(name: string): Promise<{
    rtsp_protocol: string;
    rtsp_host: string;
    rtsp_port: number | null;
    rtsp_path: string;
    rtsp_username: string | null;
    password_configured: boolean;
  } | null> {
    let cam: Record<string, unknown>;
    try {
      cam = (await this.client.getCameraSource(name)) as Record<string, unknown>;
    } catch {
      return null; // HGVision không có camera này / đang lỗi ⇒ FE tự điền theo IP thiết bị.
    }
    const raw = [cam.camera_url, cam.main_url].find((v) => typeof v === 'string' && v.trim()) as string | undefined;
    if (!raw) return null;
    let u: URL;
    try {
      u = new URL(raw.trim());
    } catch {
      return null;
    }
    const protocol = u.protocol.replace(':', '').toLowerCase();
    const userFromUrl = u.username ? decodeURIComponent(u.username) : '';
    const userField = typeof cam.username === 'string' ? cam.username : '';
    return {
      rtsp_protocol: protocol === 'rtsps' ? 'rtsps' : 'rtsp',
      rtsp_host: u.hostname,
      rtsp_port: u.port ? Number(u.port) : null,
      rtsp_path: `${u.pathname || '/'}${u.search}`,
      rtsp_username: userFromUrl || userField || null,
      password_configured: !!u.password || (typeof cam.password === 'string' && cam.password !== ''),
    };
  }

  /** Path playlist live trên HGVision (tương đối HGVISION_BASE_URL) + trạng thái camera. */
  async liveSource(name: string): Promise<{
    upstream: string;
    source: MediaSource;
    online: boolean;
    zone: CameraZone | null;
  }> {
    const cams = await this.cached('cameras', LIST_TTL_MS, () =>
      this.client.listCameras(),
    );
    const cam = cams.find((c) => c.camera_name === name);
    if (!cam) throw new NotFoundException('Camera không tồn tại trên HGVision');
    const { source, path: upstream } = resolveLiveSource(
      cam.live_hls_path,
      name,
      this.config.get<string>('HGVISION_BASE_URL', ''),
    );
    const zones = await this.zoneMap();
    return {
      upstream,
      source,
      online: String(cam.status ?? '').toLowerCase() === 'online',
      zone: zones.get(normName(name)) ?? null,
    };
  }

  /** Playlist live của 1 camera, đã viết lại mọi URI để đi qua proxy BE. */
  async livePlaylist(name: string): Promise<string> {
    const { upstream, source } = await this.liveSource(name);
    const res = await this.call(() =>
      this.client.fetchPublicMedia(upstream, undefined, source),
    );
    const body = res.body.toString('utf8');
    assertHlsPlaylist(body);
    return rewritePlaylist(body, upstream, source);
  }

  /** Proxy 1 file media (segment, playlist con). Chặn mọi path API ngoài playback. */
  async media(path: string, range?: string, source: MediaSource = 'api') {
    assertMediaPath(path);
    const res = await this.call(() =>
      this.client.fetchPublicMedia(path, range, source),
    );
    const type = res.headers.get('content-type') ?? 'application/octet-stream';
    if (/mpegurl/i.test(type) || /\.m3u8(\?|$)/i.test(path)) {
      const body = res.body.toString('utf8');
      assertHlsPlaylist(body);
      return {
        status: 200,
        contentType: 'application/vnd.apple.mpegurl',
        body: Buffer.from(rewritePlaylist(body, path, source)),
        headers: {} as Record<string, string>,
      };
    }
    const headers: Record<string, string> = {};
    for (const h of ['content-range', 'accept-ranges', 'cache-control']) {
      const v = res.headers.get(h);
      if (v) headers[h] = v;
    }
    return { status: res.status, contentType: type, body: res.body, headers };
  }

  private readonly liveSegments = new Map<string, LiveSegmentEntry>();

  /**
   * Video live của ĐÚNG một camera, dùng khi người xem không có quyền camera chung (trang live
   * cuộc họp). `path` null = playlist gốc; khác null thì phải nằm trong thư mục luồng của camera đó.
   */
  async liveMedia(
    cameraName: string,
    path: string | null,
    toProxy: (path: string) => string,
  ): Promise<LiveMediaFile> {
    const { upstream, source } = await this.liveSource(cameraName);
    const target = path ?? upstream;
    if (path !== null && !isInLiveDir(path, upstream)) {
      throw new BadRequestException('Đường dẫn media không hợp lệ');
    }
    const isPlaylist = (type: string) =>
      /mpegurl/i.test(type) || /\.m3u8(\?|$)/i.test(target);
    const load = async (): Promise<LiveMediaFile> => {
      const res = await this.call(() =>
        this.client.fetchPublicMedia(target, undefined, source),
      );
      const contentType =
        res.headers.get('content-type') ?? 'application/octet-stream';
      if (path !== null && !isPlaylist(contentType)) {
        return { status: res.status, contentType, body: res.body };
      }
      const body = res.body.toString('utf8');
      assertHlsPlaylist(body);
      return {
        status: 200,
        contentType: 'application/vnd.apple.mpegurl',
        body: Buffer.from(rewritePlaylist(body, target, source, toProxy)),
      };
    };
    if (path === null || isPlaylist('')) return load();
    return this.cachedLiveSegment(`${source}:${target}`, load);
  }

  private cachedLiveSegment(
    key: string,
    load: () => Promise<LiveMediaFile>,
  ): Promise<LiveMediaFile> {
    const now = Date.now();
    for (const [k, e] of this.liveSegments) {
      if (now - e.at >= LIVE_SEGMENT_TTL_MS) this.liveSegments.delete(k);
    }
    const hit = this.liveSegments.get(key);
    if (hit) return hit.value;

    const entry: LiveSegmentEntry = { at: now, bytes: 0, value: load() };
    this.liveSegments.set(key, entry);
    entry.value.then(
      (file) => {
        entry.bytes = file.body.length;
        this.trimLiveSegments();
      },
      () => {
        if (this.liveSegments.get(key) === entry) this.liveSegments.delete(key);
      },
    );
    return entry.value;
  }

  private trimLiveSegments(): void {
    let bytes = 0;
    for (const e of this.liveSegments.values()) bytes += e.bytes;
    for (const [k, e] of this.liveSegments) {
      if (
        bytes <= LIVE_SEGMENT_MAX_BYTES &&
        this.liveSegments.size <= LIVE_SEGMENT_MAX_ENTRIES
      ) {
        return;
      }
      this.liveSegments.delete(k);
      bytes -= e.bytes;
    }
  }

  // ───────────── Xem lại (playback) ─────────────

  /**
   * Các khoảng có ghi hình + danh sách đoạn ghi (kèm thumbnail qua proxy BE) của 1 camera.
   * HGVision trả 404 khi không có bản ghi ⇒ coi là rỗng. Danh sách đoạn lỗi (vd 503
   * playback DB chưa sẵn sàng) không làm hỏng danh sách khoảng.
   */
  async playbackRecordings(
    camera: string,
    fromMs: number,
    toMs: number,
  ): Promise<PlaybackRecordings> {
    assertPlaybackWindow(fromMs, toMs, PLAYBACK_MAX_WINDOW_MS);
    await this.assertCameraExists(camera);
    const q = playbackQuery(camera, fromMs, toMs);
    const json = async <T>(path: string): Promise<T[]> => {
      try {
        const res = await this.call(() => this.client.fetchPublicMedia(path));
        const data = JSON.parse(res.body.toString('utf8')) as unknown;
        return Array.isArray(data) ? (data as T[]) : [];
      } catch (e) {
        if (e instanceof HttpException && e.getStatus() === 404) return [];
        throw e;
      }
    };
    const [ranges, segments] = await Promise.all([
      json<{ start_ms: number; end_ms: number }>(
        `/api/playback/recordings?${q}`,
      ),
      json<HgSegment>(`/api/recording/segments?${q}`).catch(
        (e: unknown): HgSegment[] => {
          this.logger.warn(`Không lấy được recording/segments: ${String(e)}`);
          return [];
        },
      ),
    ]);
    const clip = (s: number, e: number) => ({
      startMs: Math.max(Number(s), fromMs),
      endMs: Math.min(Number(e), toMs),
    });
    return {
      camera,
      fromMs,
      toMs,
      ranges: ranges
        .filter((r) => Number.isFinite(r.start_ms) && Number.isFinite(r.end_ms))
        .map((r) => clip(r.start_ms, r.end_ms))
        .filter((r) => r.endMs > r.startMs)
        .sort((a, b) => a.startMs - b.startMs),
      segments: segments
        .filter((s) => Number.isFinite(s.start_ms) && Number.isFinite(s.end_ms))
        .map((s) => ({
          ...clip(s.start_ms, s.end_ms),
          thumbUrl: proxiedMediaUrl(s.thumb_url),
        }))
        .filter((s) => s.endMs > s.startMs)
        .sort((a, b) => a.startMs - b.startMs),
    };
  }

  /** Playlist HLS xem lại trong khoảng thời gian, URI đã viết lại qua proxy BE. */
  async playbackPlaylist(
    camera: string,
    fromMs: number,
    toMs: number,
  ): Promise<string> {
    assertPlaybackWindow(fromMs, toMs, PLAYBACK_MAX_WINDOW_MS);
    await this.assertCameraExists(camera);
    const path = `/api/playback/playlist?${playbackQuery(camera, fromMs, toMs)}`;
    const res = await this.call(() => this.client.fetchPublicMedia(path));
    const body = res.body.toString('utf8');
    assertHlsPlaylist(body);
    return rewritePlaylist(body, path);
  }

  /** Luồng MP4 để tải đoạn xem lại (tối đa PLAYBACK_MAX_DOWNLOAD_MS). */
  async playbackDownload(camera: string, fromMs: number, toMs: number) {
    assertPlaybackWindow(fromMs, toMs, PLAYBACK_MAX_DOWNLOAD_MS);
    await this.assertCameraExists(camera);
    const path = `/api/playback/download?${playbackQuery(camera, fromMs, toMs)}`;
    const res = await this.call(() =>
      this.client.streamPublicMedia(path, PLAYBACK_DOWNLOAD_TIMEOUT_MS),
    );
    return {
      body: res.body,
      contentLength: res.headers.get('content-length'),
      fileName: playbackFileName(camera, fromMs, toMs),
    };
  }

  private async assertCameraExists(name: string): Promise<void> {
    const cams = await this.cached('cameras', LIST_TTL_MS, () =>
      this.client.listCameras(),
    );
    if (!cams.some((c) => c.camera_name === name)) {
      throw new NotFoundException('Camera không tồn tại trên HGVision');
    }
  }

  private cached<T>(
    key: string,
    ttl: number,
    load: () => Promise<T>,
  ): Promise<T> {
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < ttl) return hit.value as Promise<T>;
    const value = this.call(load);
    this.cache.set(key, { at: Date.now(), value });
    // Lỗi không được nằm lại trong cache.
    value.catch(() => this.cache.delete(key));
    return value;
  }

  private async call<T>(fn: () => Promise<T>): Promise<T> {
    if (!this.configured) {
      throw new HttpException(
        {
          success: false,
          message: 'HGVision chưa được cấu hình trên máy chủ.',
          error: { code: 'HGVISION_NOT_CONFIGURED', details: {} },
        },
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    try {
      return await fn();
    } catch (e) {
      throw toHttp(e);
    }
  }
}

export interface CameraZone {
  id: string | null;
  name: string | null;
  building?: string | null;
  roomId?: string | null;
  roomName?: string | null;
  tags?: string[];
  displayName?: string | null;
  servedRoomNames?: string[];
}

/** So khớp tên camera không phân biệt hoa thường/khoảng trắng thừa. */
export const normName = (name: string) =>
  String(name ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();

function toOverview(
  c: HgvisionCamera,
  h?: HgvisionCameraHealth,
  zone?: CameraZone,
): CameraOverviewItem {
  const online = String(c.status ?? '').toLowerCase() === 'online';
  return {
    name: c.camera_name,
    displayName: zone?.displayName ?? null,
    servedRoomNames: zone?.servedRoomNames ?? [],
    index: c.camera_index ?? null,
    group: c.camera_group || null,
    zoneId: zone?.id ?? null,
    zoneName: zone?.name ?? null,
    building: zone?.building ?? null,
    roomId: zone?.roomId ?? null,
    roomName: zone?.roomName ?? null,
    tags: zone?.tags ?? [],
    status: online ? 'online' : 'offline',
    usingAi: !!c.using_ai,
    usingFace: !!c.using_face_recognition,
    usingPlate: !!c.using_lp_recognition,
    usingRecord: !!c.using_record,
    fps: c.fps ?? null,
    latitude: toCoord(c.latitude),
    longitude: toCoord(c.longitude),
    health: h
      ? {
          level: h.level ?? null,
          reasons: h.reasons ?? [],
          fps: h.fps ?? null,
          fpsExpected: h.fps_expected ?? null,
          bitrateKbps: h.bitrate_kbps ?? null,
          latencyMs: h.latency_ms ?? null,
          disconnects24h: h.disconnects_24h ?? null,
          updatedAt: h.updated_ms ? new Date(h.updated_ms).toISOString() : null,
        }
      : null,
    liveUrl: `${API_PREFIX}/hgvision/live/${encodeURIComponent(c.camera_name)}/index.m3u8`,
  };
}

/** Che user:pass trong URL (rtsp://admin:123@ip → rtsp://***@ip) — nhật ký HGVision có thể chứa. */
export function maskUrlCredentials<T>(v: T): T {
  if (typeof v !== 'string') return v;
  return v.replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, '$1***@') as T;
}

/** live_hls_path có thể là path tương đối hoặc URL đầy đủ trỏ về chính HGVision. */
export function toUpstreamPath(raw: string, baseUrl: string): string {
  if (/^https?:\/\//i.test(raw)) {
    const u = new URL(raw);
    const b = baseUrl ? new URL(baseUrl) : null;
    if (b && u.host !== b.host) {
      throw new BadRequestException(
        'live_hls_path trỏ ra ngoài máy chủ HGVision',
      );
    }
    return u.pathname + u.search;
  }
  return raw.startsWith('/') ? raw : `/${raw}`;
}

export function assertMediaPath(path: string): void {
  const ok =
    path.startsWith('/') &&
    !path.startsWith('//') &&
    !path.includes('..') &&
    (!path.startsWith('/api/') ||
      path.startsWith('/api/playback/') ||
      path.startsWith('/api/recording/'));
  if (!ok) throw new BadRequestException('Đường dẫn media không hợp lệ');
}

// eslint-disable-next-line no-control-regex -- cố ý tìm ký tự điều khiển
const CONTROL_CHARS = /[\x00-\x1f\x7f]/;

/**
 * `path` có phải file nằm trong thư mục chứa playlist live của camera hay không. Chặn cả các
 * cách viết mã hóa để thoát thư mục (`%2e%2e`, `%2f`, `%5c`, mã hóa hai lần).
 */
export function isInLiveDir(path: string, upstreamPlaylist: string): boolean {
  // fetch() lặng lẽ bỏ tab/xuống dòng khỏi URL, nên phải chặn chúng rồi mới so đường dẫn.
  if (CONTROL_CHARS.test(path)) return false;
  const pathname = path.split('?')[0];
  const upstream = upstreamPlaylist.split('?')[0];
  const dir = upstream.slice(0, upstream.lastIndexOf('/') + 1);
  if (dir.length <= 1 || !pathname.startsWith(dir)) return false;
  const rest = pathname.slice(dir.length);
  if (!rest) return false;
  let decoded: string;
  let resolved: URL;
  try {
    decoded = decodeURIComponent(rest);
    resolved = new URL(path, 'http://hgvision.local');
  } catch {
    return false;
  }
  // Đường dẫn mà fetch() thật sự gọi cũng phải còn nằm trong thư mục của camera.
  const realDir = new URL(dir, 'http://hgvision.local').pathname;
  return (
    resolved.host === 'hgvision.local' &&
    resolved.pathname.startsWith(realDir) &&
    !decoded.includes('..') &&
    !/[%\\]/.test(decoded) &&
    !CONTROL_CHARS.test(decoded) &&
    !/%2f/i.test(rest)
  );
}

/**
 * Xác định luồng live của camera. HGVision (OpenAPI) trả `live_hls_path` là TÊN path trên
 * MediaMTX (vd `afcd30ac-…` hoặc `…_sub`), không phải URL ⇒ phát qua HGVISION_HLS_BASE_URL
 * tại `/<tên>/index.m3u8`. Giá trị có dấu `/` hoặc URL đầy đủ thì coi là path trên :8113.
 */
export function resolveLiveSource(
  livePath: string | undefined,
  cameraName: string,
  baseUrl: string,
): { source: MediaSource; path: string } {
  const v = (livePath ?? '').trim();
  if (v && !v.includes('/')) {
    return { source: 'hls', path: `/${encodeURIComponent(v)}/index.m3u8` };
  }
  return {
    source: 'api',
    path: toUpstreamPath(
      v || `/live/${encodeURIComponent(cameraName)}/index.m3u8`,
      baseUrl,
    ),
  };
}

/** Nội dung phải là playlist HLS; HGVision trả trang HTML/đăng nhập khi sai path ⇒ báo 502 rõ ràng. */
export function assertHlsPlaylist(body: string): void {
  // trimStart() bỏ cả BOM U+FEFF.
  if (!body.trimStart().startsWith('#EXTM3U')) {
    throw new HttpException(
      {
        success: false,
        message: 'HGVision không trả luồng video (nội dung không phải HLS).',
        error: { code: 'HGVISION_LIVE_NOT_HLS', details: {} },
      },
      HttpStatus.BAD_GATEWAY,
    );
  }
}

/** Viết lại URI trong playlist HLS (dòng segment + URI="…") sang proxy BE /hgvision/stream. */
export function rewritePlaylist(
  body: string,
  playlistPath: string,
  source: MediaSource = 'api',
  toProxy: (path: string) => string = (path) =>
    `${API_PREFIX}/hgvision/stream?path=${encodeURIComponent(path)}${source === 'hls' ? '&src=hls' : ''}`,
): string {
  const base = new URL(playlistPath, 'http://hg.local');
  const proxied = (uri: string) => {
    const u = new URL(uri, base);
    if (u.host !== 'hg.local') return uri; // URL ngoài: giữ nguyên, không proxy
    return toProxy(u.pathname + u.search);
  };
  return body
    .split(/\r?\n/)
    .map((line) => {
      const t = line.trim();
      if (!t) return line;
      if (t.startsWith('#')) {
        return line.replace(
          /URI="([^"]+)"/g,
          (_m, uri: string) => `URI="${proxied(uri)}"`,
        );
      }
      return proxied(t);
    })
    .join('\n');
}

/** from < to, cả hai hợp lệ, độ dài không vượt max. */
export function assertPlaybackWindow(
  fromMs: number,
  toMs: number,
  maxMs: number,
): void {
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || fromMs <= 0) {
    throw new BadRequestException('Thời gian bắt đầu/kết thúc không hợp lệ');
  }
  if (toMs <= fromMs) {
    throw new BadRequestException(
      'Thời gian kết thúc phải sau thời gian bắt đầu',
    );
  }
  if (toMs - fromMs > maxMs) {
    throw new BadRequestException(
      `Khoảng thời gian tối đa ${Math.round(maxMs / 60_000)} phút`,
    );
  }
}

function playbackQuery(camera: string, fromMs: number, toMs: number): string {
  return new URLSearchParams({
    camera_id: camera,
    start_time: String(Math.floor(fromMs)),
    end_time: String(Math.floor(toMs)),
  }).toString();
}

/**
 * thumb_url/file_url của HGVision là URL tuyệt đối theo Host BE đã gọi ⇒ chỉ giữ path,
 * đưa qua proxy /hgvision/stream (chỉ nhận /api/recording/... và /api/playback/...).
 */
export function proxiedMediaUrl(raw: string | undefined | null): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw, 'http://hg.local');
    const path = u.pathname + u.search;
    assertMediaPath(path);
    return `${API_PREFIX}/hgvision/stream?path=${encodeURIComponent(path)}`;
  } catch {
    return null;
  }
}

/** Tên file tải: <camera>_<yyyyMMdd-HHmm>_<HHmm>.mp4 theo giờ Việt Nam, bỏ ký tự lạ. */
export function playbackFileName(
  camera: string,
  fromMs: number,
  toMs: number,
): string {
  const vn = (ms: number) =>
    new Date(ms + 7 * 3600_000).toISOString().replace(/[-:]/g, '');
  const safe =
    camera
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/gi, 'd')
      .replace(/[^A-Za-z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'camera';
  const a = vn(fromMs);
  const b = vn(toMs);
  return `${safe}_${a.slice(0, 8)}-${a.slice(9, 13)}_${b.slice(9, 13)}.mp4`;
}

function toHttp(e: unknown): HttpException {
  if (e instanceof HttpException) return e;
  if (e instanceof HgvisionError) {
    const map: Record<number, [HttpStatus, string, string]> = {
      0: [
        HttpStatus.SERVICE_UNAVAILABLE,
        'HGVISION_UNAVAILABLE',
        'Không kết nối được HGVision.',
      ],
      400: [HttpStatus.BAD_REQUEST, 'HGVISION_BAD_REQUEST', e.message],
      401: [
        HttpStatus.BAD_GATEWAY,
        'HGVISION_AUTH_FAILED',
        'HGVision từ chối client id/secret.',
      ],
      403: [
        HttpStatus.BAD_GATEWAY,
        'HGVISION_SCOPE_MISSING',
        'Client HGVision thiếu quyền (scope) hoặc đã hết số camera theo giấy phép.',
      ],
      409: [HttpStatus.CONFLICT, 'HGVISION_CONFLICT', e.message],
      404: [
        HttpStatus.NOT_FOUND,
        'HGVISION_NOT_FOUND',
        'Không tìm thấy trên HGVision.',
      ],
    };
    const [status, code, message] =
      e.code === 'WRITE_DISABLED'
        ? [HttpStatus.FORBIDDEN, 'HGVISION_WRITE_DISABLED', e.message]
        : (map[e.status] ?? [
            HttpStatus.BAD_GATEWAY,
            'HGVISION_ERROR',
            e.message,
          ]);
    return new HttpException(
      {
        success: false,
        message,
        error: { code, details: { upstreamStatus: e.status } },
      },
      status,
    );
  }
  return new HttpException(
    {
      success: false,
      message: 'Lỗi khi gọi HGVision.',
      error: { code: 'HGVISION_ERROR', details: {} },
    },
    HttpStatus.BAD_GATEWAY,
  );
}

/** HGVision trả toạ độ dạng số (có thể chuỗi); 0/không hợp lệ → null. */
function toCoord(v: unknown): number | null {
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) && n !== 0 ? n : null;
}
