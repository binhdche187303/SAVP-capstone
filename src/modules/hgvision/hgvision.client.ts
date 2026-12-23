/**
 * HgvisionClient — gọi API tích hợp HGVision (docs/hgvision/openapi-1.0.0.json).
 *
 * Xác thực OAuth client credentials (POST /api/oauth/token), tự lấy token mới khi
 * sắp hết hạn và thử lại MỘT lần khi gặp 401. HGVision KHÔNG có webhook ⇒ sự kiện
 * lấy bằng cách poll GET /api/history (xem HgvisionPollerService).
 * SEC-01: KHÔNG log client_secret / access token.
 */

export interface HgvisionClientDeps {
  baseUrl: string; // vd http://192.168.1.10:8113
  clientId: string;
  clientSecret: string;
  timeoutMs: number;
  /** HGVISION_HLS_BASE_URL — MediaMTX phát live (vd http://192.168.1.10:8888). */
  hlsBaseUrl?: string;
  /** HGVISION_WRITE_ENABLED — tắt mặc định để máy trường không bị ghi nhầm khi mới pull code. */
  writeEnabled?: boolean;
}

/** HistoryObject (OpenAPI) — chỉ các field SAVP dùng. Thời gian = epoch GIÂY. */
export interface HgvisionHistoryObject {
  object_id: string;
  camera_id: string; // tên camera
  object_type?: string;
  face_ident_text?: string;
  face_image_path?: string;
  lp_text?: string;
  /** Loại biển HGVision trả (VD "Biển xanh", "Biển trắng"). */
  lp_type?: string;
  lp_image_path?: string;
  object_image_path?: string;
  first_timestamp?: number;
  last_timestamp?: number;
  confidence?: number;
}

export interface HgvisionHistoryPage {
  total: number;
  page: number;
  page_size: number;
  data: HgvisionHistoryObject[];
}

export interface HgvisionHistoryQuery {
  startTime: number; // epoch giây
  endTime: number; // epoch giây
  hasFace?: boolean;
  /** Lọc theo tên camera (camera_id). */
  cameraIds?: string[];
  /** Lọc theo định danh khuôn mặt (face_ident). */
  faceIdent?: string;
  page?: number;
  pageSize?: number;
}

/** Quỹ đạo 1 đối tượng (GET /api/counting-objects/{object_id}/trajectory). */
export interface HgvisionTrajectory {
  object_id?: string;
  camera_id?: string;
  object_type?: string;
  object_image_path?: string;
  points?: Array<{ timestamp: number; x: number; y: number; w?: number; h?: number }>;
  lines?: HgvisionCountingLine[];
  [k: string]: unknown;
}

type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/** Nguồn media: 'api' = HGVision :8113 (playback/recording), 'hls' = MediaMTX live. */
export type MediaSource = 'api' | 'hls';

/** Field nhạy cảm của CameraObject (tài khoản camera, URL RTSP) — luôn bỏ trước khi trả ra ngoài BE. */
export const CAMERA_SECRET_FIELDS = [
  'username',
  'password',
  'camera_url',
  'url_playback',
  'main_url',
  'sub_url',
] as const;

/** CameraObject (GET /api/cameras). `camera_name` là khoá chính, chính là `camera_id` ở history. */
export interface HgvisionCamera {
  camera_name: string;
  camera_id?: string;
  camera_index?: number;
  camera_group?: string;
  status?: string; // Online | Offline
  live_hls_path?: string;
  using_ai?: boolean;
  using_face_recognition?: boolean;
  using_lp_recognition?: boolean;
  using_record?: boolean;
  fps?: number;
  ip_address?: string;
  avatar_path?: string;
  [k: string]: unknown;
}

export interface HgvisionCameraHealth {
  camera_name: string;
  camera_index?: number;
  level?: string; // good | warning | bad | offline
  reasons?: string[];
  notes?: string[];
  fps?: number;
  fps_expected?: number;
  bitrate_kbps?: number;
  latency_ms?: number | null;
  reachable?: boolean;
  stream_ready?: boolean;
  disconnects_24h?: number;
  updated_ms?: number;
  [k: string]: unknown;
}

export interface HgvisionCameraLog {
  id: number;
  level?: string;
  message?: string;
  [k: string]: unknown;
}

export interface HgvisionGroup {
  GROUP_NAME: string;
  DESCRIPTION?: string;
  LATITUDE?: number;
  LONGITUDE?: number;
  camera_count?: number;
}

export interface HgvisionCountingLine {
  line_id: string;
  line_name?: string;
  camera_name: string;
  in_count?: number;
  out_count?: number;
  object_types?: string[];
  [k: string]: unknown;
}

export interface HgvisionCounts {
  in_count: number;
  out_count: number;
  [k: string]: unknown;
}

export interface HgvisionTimeseriesPoint {
  bucket_start: number;
  in_count: number;
  out_count: number;
}

export interface HgvisionResources {
  cpu?: { percent: number };
  memory?: { percent: number; used?: number; total?: number };
  disk?: { percent: number; used?: number; total?: number };
  gpu?: { memory_percent?: number; utilization?: number; [k: string]: unknown };
}

export interface HgvisionPage<T> {
  total: number;
  page: number;
  page_size: number;
  data: T[];
}

export interface HgvisionListQuery {
  page?: number;
  pageSize?: number;
  search?: string;
  isBlacklist?: boolean;
}

export interface HgvisionFace {
  face_ident: string;
  face_infor?: string;
  is_blacklist?: number | boolean;
  visible_to?: string;
  [k: string]: unknown;
}

export interface HgvisionPlate {
  license_plate: string;
  ident?: string;
  lp_infor?: string;
  is_blacklist?: number | boolean;
  visible_to?: string;
  [k: string]: unknown;
}

export interface HgvisionFaceUpload {
  data: Buffer;
  filename?: string;
  contentType?: string; // image/jpeg | image/png
}

interface HgvisionFaceSearchRaw {
  total_faces?: number;
  faces?: Array<{ matches?: Array<{ face_ident?: string; score?: number }> }>;
  results?: Array<{ matches?: Array<{ face_ident?: string; score?: number }> }>;
}

export interface HgvisionFaceSearchResult {
  faceCount: number;
  matches: Array<{ faceIdent: string; score: number }>;
}

export interface HgvisionRegisterFaceInput {
  faceIdent: string; // = mã người dùng SAVP
  faceInfor?: string; // họ tên
  images: HgvisionFaceUpload[];
  isBlacklist?: boolean;
  visibleTo?: string;
  skipQualityCheck?: boolean;
}

export interface HgvisionRegisterResult {
  message?: string;
  registered: number;
  failed: number;
}

export interface HgvisionPlateInput {
  licensePlate: string;
  ident: string;
  lpInfor?: string;
  visibleTo?: string;
  isBlacklist?: boolean;
}

/** Bỏ tài khoản/URL RTSP camera — KHÔNG được để lọt xuống FE (SEC-01). */
export function stripCameraSecrets<T extends object>(cam: T): T {
  const out: Record<string, unknown> = { ...(cam as Record<string, unknown>) };
  for (const k of CAMERA_SECRET_FIELDS) delete out[k];
  return out as T;
}

const seg = (v: string) => encodeURIComponent(v);

function listParams(q: HgvisionListQuery): string {
  const p = new URLSearchParams({
    page: String(q.page ?? 1),
    page_size: String(q.pageSize ?? 50),
  });
  if (q.search) p.set('search', q.search);
  if (q.isBlacklist !== undefined)
    p.set('is_blacklist', q.isBlacklist ? '1' : '0');
  return p.toString();
}

export class HgvisionError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
    this.name = 'HgvisionError';
  }
}

/** Làm mới token sớm hơn hạn thật để tránh dùng token vừa hết hạn giữa chừng. */
const TOKEN_REFRESH_MARGIN_MS = 60_000;

/** Body POST /api/cameras (OpenAPI HGVision: CameraCreate). */
export interface HgvisionCameraCreate {
  camera_name: string;
  camera_url: string;
  sub_url?: string;
  camera_group?: string;
  protocol_type?: 'RTSP' | 'ONVIF';
  ip_address?: string;
  port?: string;
  username?: string;
  password?: string;
  latitude?: number;
  longitude?: number;
  using_ai?: boolean;
  using_face_recognition?: boolean;
  using_lp_recognition?: boolean;
  using_record?: boolean;
  is_showing?: boolean;
  auto_scan_sub_url?: boolean;
}

export interface HgvisionOnvifCredentials {
  ip_address: string;
  port: string;
  username: string;
  password: string;
  profile_token?: string;
}

export interface HgvisionOnvifUrls {
  main_url?: string;
  sub_url?: string;
  urls?: { profile?: string; url?: string }[];
}

export interface HgvisionOnvifConfig {
  codec?: string;
  image_width?: number;
  image_height?: number;
  bitrate?: number;
  fps?: number;
  profile_token?: string;
  supported_codecs?: string[];
}

export class HgvisionClient {
  private token: string | null = null;
  private tokenExpiresAt = 0;
  private scopes: string[] = [];

  constructor(private readonly deps: HgvisionClientDeps) {}

  get grantedScopes(): readonly string[] {
    return this.scopes;
  }

  searchHistory(q: HgvisionHistoryQuery): Promise<HgvisionHistoryPage> {
    const params = new URLSearchParams({
      start_time: String(q.startTime),
      end_time: String(q.endTime),
      page: String(q.page ?? 1),
      page_size: String(q.pageSize ?? 100),
    });
    if (q.hasFace !== undefined) params.set('has_face', String(q.hasFace));
    if (q.cameraIds?.length) params.set('camera_id', q.cameraIds.join(','));
    if (q.faceIdent) params.set('face_ident', q.faceIdent);
    return this.get<HgvisionHistoryPage>(`/api/history?${params.toString()}`);
  }

  /**
   * Tải ảnh `*_image_path` qua GET /api/media/images/{image_path} → base64 (không kèm
   * tiền tố data URL). Giữ nguyên dấu `/` trong path, chỉ encode từng đoạn.
   */
  async fetchImageBase64(imagePath: string): Promise<string> {
    const encoded = imagePath
      .replace(/^\/+/, '')
      .split('/')
      .map(encodeURIComponent)
      .join('/');
    const res = await this.authedGet(`/api/media/images/${encoded}`, 'image/*');
    if (!res.ok) throw await this.toError(res);
    return Buffer.from(await res.arrayBuffer()).toString('base64');
  }

  /**
   * Tải file live/playback công khai của HGVision (HLS playlist, segment .ts) để BE proxy
   * xuống FE. Chỉ nhận path tương đối trên chính HGVISION_BASE_URL, KHÔNG nhận URL ngoài.
   */
  async fetchPublicMedia(
    path: string,
    range?: string,
    source: MediaSource = 'api',
  ): Promise<{ status: number; headers: Headers; body: Buffer }> {
    // fetch() bỏ tab/xuống dòng khỏi URL: ".<tab>." sẽ thành ".." và lọt qua mọi bước kiểm tra trước đó.
    // eslint-disable-next-line no-control-regex -- cố ý tìm ký tự điều khiển
    const hasControlChar = /[\x00-\x1f\x7f]/.test(path);
    if (!path.startsWith('/') || path.startsWith('//') || hasControlChar) {
      throw new HgvisionError('Đường dẫn media không hợp lệ.', 400);
    }
    const base = source === 'hls' ? this.deps.hlsBaseUrl : this.deps.baseUrl;
    if (!base) {
      throw new HgvisionError(
        source === 'hls'
          ? 'HGVISION_HLS_BASE_URL chưa cấu hình.'
          : 'HGVISION_BASE_URL chưa cấu hình.',
        0,
      );
    }
    // HLS live (MediaMTX) không dùng token; API :8113 kèm token (xem mediaAuthHeaders).
    const withAuth = source === 'api';
    const build = async (): Promise<RequestInit> => ({
      method: 'GET',
      headers: {
        ...(range ? { Range: range } : {}),
        ...(withAuth ? await this.mediaAuthHeaders() : {}),
      },
    });
    let res = await this.fetchWithTimeout(path, await build(), base);
    if (res.status === 401 && withAuth && this.hasCredentials()) {
      this.token = null;
      res = await this.fetchWithTimeout(path, await build(), base);
    }
    if (!res.ok) throw await this.toError(res);
    return {
      status: res.status,
      headers: res.headers,
      body: Buffer.from(await res.arrayBuffer()),
    };
  }

  /**
   * Như fetchPublicMedia nhưng KHÔNG đọc hết vào RAM: trả luồng body để BE pipe thẳng
   * về trình duyệt (tải video xem lại). Timeout riêng vì ghép MP4 lâu hơn gọi API thường.
   */
  async streamPublicMedia(
    path: string,
    timeoutMs: number,
  ): Promise<{ status: number; headers: Headers; body: ReadableStream }> {
    if (!path.startsWith('/') || path.startsWith('//')) {
      throw new HgvisionError('Đường dẫn media không hợp lệ.', 400);
    }
    if (!this.deps.baseUrl) {
      throw new HgvisionError('HGVISION_BASE_URL chưa cấu hình.', 0);
    }
    const send = async (): Promise<Response> => {
      try {
        return await fetch(new URL(path, this.deps.baseUrl), {
          method: 'GET',
          headers: await this.mediaAuthHeaders(),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (e) {
        if (e instanceof HgvisionError) throw e;
        throw new HgvisionError(
          `Không kết nối được HGVision: ${e instanceof Error ? e.message : 'unknown'}`,
          0,
        );
      }
    };
    let res = await send();
    if (res.status === 401 && this.hasCredentials()) {
      this.token = null;
      res = await send();
    }
    if (!res.ok || !res.body) throw await this.toError(res);
    return { status: res.status, headers: res.headers, body: res.body };
  }

  /** Thử lấy token: dùng cho trang kiểm tra kết nối. */
  async ping(): Promise<void> {
    await this.accessToken();
  }

  // ───────────── Camera (cameras:read) ─────────────

  /** Danh sách camera, ĐÃ bỏ tài khoản/URL RTSP. */
  async listCameras(): Promise<HgvisionCamera[]> {
    const cams = await this.get<HgvisionCamera[]>('/api/cameras');
    return (cams ?? []).map((c) => stripCameraSecrets(c));
  }

  async getCamera(name: string): Promise<HgvisionCamera> {
    return stripCameraSecrets(
      await this.get<HgvisionCamera>(`/api/cameras/${seg(name)}`),
    );
  }

  /**
   * URL luồng RTSP + tài khoản của 1 camera, CÓ cả trường nhạy cảm. Chỉ dùng nội bộ BE để điền sẵn
   * form cấu hình luồng (bên gọi phải tự bỏ mật khẩu trước khi trả ra ngoài).
   */
  async getCameraSource(name: string): Promise<HgvisionCamera> {
    return this.get<HgvisionCamera>(`/api/cameras/${seg(name)}`);
  }

  async listCameraStatuses(): Promise<HgvisionCamera[]> {
    const cams = await this.get<HgvisionCamera[]>('/api/cameras/statuses');
    return (cams ?? []).map((c) => stripCameraSecrets(c));
  }

  async listCamerasHealth(): Promise<HgvisionCameraHealth[]> {
    const res = await this.get<{ items?: HgvisionCameraHealth[] }>(
      '/api/cameras/health',
    );
    return res?.items ?? [];
  }

  getCameraHealth(name: string): Promise<HgvisionCameraHealth> {
    return this.get<HgvisionCameraHealth>(`/api/cameras/${seg(name)}/health`);
  }

  getCameraLogs(
    name: string,
    q: { limit?: number; beforeId?: number; level?: string } = {},
  ): Promise<{ items: HgvisionCameraLog[]; has_more: boolean }> {
    const p = new URLSearchParams({ limit: String(q.limit ?? 50) });
    if (q.beforeId) p.set('before_id', String(q.beforeId));
    if (q.level) p.set('level', q.level);
    return this.get(`/api/cameras/${seg(name)}/logs?${p.toString()}`);
  }

  listGroups(): Promise<HgvisionGroup[]> {
    return this.get<HgvisionGroup[]>('/api/groups');
  }

  // ───────────── Vạch đếm (counting:read) ─────────────

  listCountingLines(cameraName?: string): Promise<HgvisionCountingLine[]> {
    const q = cameraName ? `?camera_name=${seg(cameraName)}` : '';
    return this.get<HgvisionCountingLine[]>(`/api/counting-lines${q}`);
  }

  getCountingCounts(
    lineId: string,
    from: number,
    to: number,
  ): Promise<HgvisionCounts> {
    return this.get(
      `/api/counting-lines/${seg(lineId)}/counts?from=${from}&to=${to}`,
    );
  }

  /** Quỹ đạo đối tượng (counting:read); `cameraName` để kèm vạch đếm + khung tham chiếu. */
  getObjectTrajectory(
    objectId: string,
    cameraName?: string,
  ): Promise<HgvisionTrajectory> {
    const q = cameraName ? `?camera_name=${seg(cameraName)}` : '';
    return this.get<HgvisionTrajectory>(
      `/api/counting-objects/${seg(objectId)}/trajectory${q}`,
    );
  }

  getCountingTimeseries(
    lineId: string,
    from: number,
    to: number,
    bucketSec = 3600,
  ): Promise<HgvisionTimeseriesPoint[]> {
    return this.get(
      `/api/counting-lines/${seg(lineId)}/timeseries?from=${from}&to=${to}&bucket=${bucketSec}`,
    );
  }

  // ───────────── Dashboard (dashboard:read) ─────────────

  getResources(): Promise<HgvisionResources> {
    return this.get<HgvisionResources>('/api/dashboard/resources');
  }

  getDashboardStats(): Promise<Record<string, unknown>> {
    return this.get('/api/dashboard/stats');
  }

  // ───────────── Playback (public, không cần token) ─────────────

  getRecordings(
    cameraName: string,
    startTime: number,
    endTime: number,
  ): Promise<unknown> {
    return this.get(
      `/api/playback/recordings?camera_id=${seg(cameraName)}&start_time=${startTime}&end_time=${endTime}`,
      false,
    );
  }

  // ───────────── Định danh: đọc (faces:read / plates:read) ─────────────

  listFaces(q: HgvisionListQuery = {}): Promise<HgvisionPage<HgvisionFace>> {
    return this.get(`/api/identification/faces?${listParams(q)}`);
  }

  /** null nếu HGVision chưa có định danh này (404). */
  async findFace(faceIdent: string): Promise<HgvisionFace | null> {
    try {
      return await this.get<HgvisionFace>(
        `/api/identification/faces/${seg(faceIdent)}`,
      );
    } catch (e) {
      if (e instanceof HgvisionError && e.status === 404) return null;
      throw e;
    }
  }

  /**
   * Tìm khuôn mặt trong ảnh so với kho định danh (faces:read). Trả số mặt phát hiện +
   * danh sách khớp (điểm giảm dần). Dùng kiểm tra ảnh đăng ký FaceID (đúng 1 mặt, trùng người khác).
   */
  async searchFace(
    image: HgvisionFaceUpload,
    topK = 3,
  ): Promise<HgvisionFaceSearchResult> {
    const form = new FormData();
    form.set('top_k', String(topK));
    this.appendImages(form, [image]);
    const data = await this.request<HgvisionFaceSearchRaw>(
      'POST',
      '/api/identification/faces/search',
      { form },
    );
    const groups = [...(data?.faces ?? []), ...(data?.results ?? [])];
    const faceCount = Number(data?.total_faces ?? groups.length) || 0;
    const matches = groups
      .flatMap((g) => g.matches ?? [])
      .filter((m) => m.face_ident)
      .map((m) => ({
        faceIdent: String(m.face_ident),
        score: Number(m.score ?? 0),
      }))
      .sort((a, b) => b.score - a.score);
    // HGVision có bản trả điểm thang 0..100. Xét theo điểm cao nhất, vì 0.8 trong thang đó là 0,8%.
    if (matches[0]?.score > 1) matches.forEach((m) => (m.score /= 100));
    return { faceCount, matches };
  }

  listPlates(q: HgvisionListQuery = {}): Promise<HgvisionPage<HgvisionPlate>> {
    return this.get(`/api/identification/license-plates?${listParams(q)}`);
  }

  // ───────────── Định danh: ghi — cần HGVISION_WRITE_ENABLED=true ─────────────

  get writeEnabled(): boolean {
    return !!this.deps.writeEnabled;
  }

  async registerFace(
    input: HgvisionRegisterFaceInput,
  ): Promise<HgvisionRegisterResult> {
    this.requireWrite();
    const form = new FormData();
    form.set('face_ident', input.faceIdent);
    if (input.faceInfor) form.set('face_infor', input.faceInfor);
    form.set('is_blacklist', input.isBlacklist ? 'true' : 'false');
    form.set('visible_to', input.visibleTo ?? 'admin_only');
    if (input.skipQualityCheck) form.set('skip_quality_check', 'true');
    this.appendImages(form, input.images);
    return this.request('POST', '/api/identification/faces', { form });
  }

  async addFaceImages(
    faceIdent: string,
    images: HgvisionFaceUpload[],
  ): Promise<HgvisionRegisterResult> {
    this.requireWrite();
    const form = new FormData();
    this.appendImages(form, images);
    return this.request(
      'POST',
      `/api/identification/faces/${seg(faceIdent)}/images`,
      { form },
    );
  }

  async updateFace(
    faceIdent: string,
    patch: { newName?: string; faceInfor?: string; isBlacklist?: boolean },
  ): Promise<HgvisionFace> {
    this.requireWrite();
    const body: Record<string, unknown> = {};
    if (patch.newName !== undefined) body.new_name = patch.newName;
    if (patch.faceInfor !== undefined) body.FACE_INFOR = patch.faceInfor;
    if (patch.isBlacklist !== undefined) body.is_blacklist = patch.isBlacklist;
    return this.request('PUT', `/api/identification/faces/${seg(faceIdent)}`, {
      json: body,
    });
  }

  async setFaceBlacklist(
    faceIdent: string,
    isBlacklist: boolean,
  ): Promise<HgvisionFace> {
    this.requireWrite();
    return this.request(
      'PATCH',
      `/api/identification/faces/${seg(faceIdent)}`,
      { json: { is_blacklist: isBlacklist } },
    );
  }

  async deleteFace(faceIdent: string): Promise<void> {
    this.requireWrite();
    await this.request('DELETE', `/api/identification/faces/${seg(faceIdent)}`);
  }

  /** POST /api/cameras (scope cameras:write). Body theo CameraCreate của OpenAPI HGVision. */
  async createCamera(input: HgvisionCameraCreate): Promise<unknown> {
    this.requireWrite();
    return this.request('POST', '/api/cameras', { json: input });
  }

  /** POST /api/groups (cameras:write). 409 = nhóm đã có. */
  async createGroup(name: string, description?: string | null): Promise<unknown> {
    this.requireWrite();
    return this.request('POST', '/api/groups', {
      json: { GROUP_NAME: name, DESCRIPTION: description ?? '' },
    });
  }

  /** PUT /api/groups/{name} (cameras:write) — chỉ sửa mô tả (API không cho đổi tên). */
  async updateGroup(name: string, description?: string | null): Promise<unknown> {
    this.requireWrite();
    return this.request('PUT', `/api/groups/${seg(name)}`, {
      json: { DESCRIPTION: description ?? '' },
    });
  }

  /** DELETE /api/groups/{name} (cameras:write). */
  async deleteGroup(name: string): Promise<void> {
    this.requireWrite();
    await this.request('DELETE', `/api/groups/${seg(name)}`);
  }

  /** PUT /api/cameras/{name} (cameras:write) — cập nhật một phần, vd `{ camera_group }`. */
  async updateCamera(
    name: string,
    patch: { camera_group?: string },
  ): Promise<unknown> {
    this.requireWrite();
    return this.request('PUT', `/api/cameras/${seg(name)}`, { json: patch });
  }

  /** POST /api/onvif/get-urls (cameras:read) — URL RTSP chính/phụ từ thiết bị ONVIF. */
  async onvifGetUrls(c: HgvisionOnvifCredentials): Promise<HgvisionOnvifUrls> {
    return this.request('POST', '/api/onvif/get-urls', { json: c });
  }

  /** POST /api/onvif/get-config (cameras:read) — cấu hình encoder của 1 profile. */
  async onvifGetConfig(
    c: HgvisionOnvifCredentials,
  ): Promise<HgvisionOnvifConfig> {
    return this.request('POST', '/api/onvif/get-config', { json: c });
  }

  /** POST /api/onvif/set-config (cameras:write) — ghi codec/độ phân giải/bitrate/FPS. */
  async onvifSetConfig(
    c: HgvisionOnvifCredentials & {
      codec?: string;
      image_width: number;
      image_height: number;
      bitrate: number;
      fps: number;
    },
  ): Promise<unknown> {
    this.requireWrite();
    return this.request('POST', '/api/onvif/set-config', { json: c });
  }

  async createPlate(input: HgvisionPlateInput): Promise<HgvisionPlate> {
    this.requireWrite();
    return this.request('POST', '/api/identification/license-plates', {
      json: {
        license_plate: input.licensePlate,
        ident: input.ident,
        lp_infor: input.lpInfor ?? '',
        visible_to: input.visibleTo ?? 'all',
        // HGVision POST/PUT biển số chỉ nhận số 0/1 (true/false → 400 Invalid request parameters).
        is_blacklist: input.isBlacklist ? 1 : 0,
      },
    });
  }

  async updatePlate(
    licensePlate: string,
    patch: Partial<Omit<HgvisionPlateInput, 'licensePlate'>>,
  ): Promise<HgvisionPlate> {
    this.requireWrite();
    const body: Record<string, unknown> = {};
    if (patch.ident !== undefined) body.ident = patch.ident;
    if (patch.lpInfor !== undefined) body.lp_infor = patch.lpInfor;
    if (patch.visibleTo !== undefined) body.visible_to = patch.visibleTo;
    if (patch.isBlacklist !== undefined)
      body.is_blacklist = patch.isBlacklist ? 1 : 0;
    return this.request(
      'PUT',
      `/api/identification/license-plates/${seg(licensePlate)}`,
      { json: body },
    );
  }

  async setPlateBlacklist(
    licensePlate: string,
    isBlacklist: boolean,
  ): Promise<HgvisionPlate> {
    this.requireWrite();
    return this.request(
      'PATCH',
      `/api/identification/license-plates/${seg(licensePlate)}`,
      { json: { is_blacklist: isBlacklist } },
    );
  }

  async deletePlate(licensePlate: string): Promise<void> {
    this.requireWrite();
    await this.request(
      'DELETE',
      `/api/identification/license-plates/${seg(licensePlate)}`,
    );
  }

  private appendImages(form: FormData, images: HgvisionFaceUpload[]): void {
    images.forEach((img, i) => {
      const type = img.contentType ?? 'image/jpeg';
      const ext = type.includes('png') ? 'png' : 'jpg';
      form.append(
        'file',
        new Blob([new Uint8Array(img.data)], { type }),
        img.filename ?? `face-${i + 1}.${ext}`,
      );
    });
  }

  private get<T>(path: string, auth = true): Promise<T> {
    return this.request<T>('GET', path, { auth });
  }

  private requireWrite(): void {
    if (!this.deps.writeEnabled) {
      throw new HgvisionError(
        'Ghi sang HGVision đang tắt (HGVISION_WRITE_ENABLED=false).',
        0,
        'WRITE_DISABLED',
      );
    }
  }

  /** Gọi API có xác thực, body JSON hoặc multipart. 401 → token mới, thử lại 1 lần. */
  private async request<T>(
    method: HttpMethod,
    path: string,
    opts: { json?: unknown; form?: FormData; auth?: boolean } = {},
  ): Promise<T> {
    const res = await this.raw(method, path, 'application/json', opts);
    if (!res.ok) throw await this.toError(res);
    if (res.status === 204) return undefined as T;
    const text = await res.text();
    return (text ? JSON.parse(text) : undefined) as T;
  }

  private authedGet(path: string, accept: string): Promise<Response> {
    return this.raw('GET', path, accept, {});
  }

  private async raw(
    method: HttpMethod,
    path: string,
    accept: string,
    opts: { json?: unknown; form?: FormData; auth?: boolean },
  ): Promise<Response> {
    const build = async (): Promise<RequestInit> => {
      const headers: Record<string, string> = { Accept: accept };
      if (opts.auth !== false) {
        headers.Authorization = `Bearer ${await this.accessToken()}`;
      }
      let body: BodyInit | undefined;
      if (opts.form) body = opts.form;
      else if (opts.json !== undefined) {
        headers['Content-Type'] = 'application/json';
        body = JSON.stringify(opts.json);
      }
      return { method, headers, body };
    };
    let res = await this.fetchWithTimeout(path, await build());
    if (res.status === 401 && opts.auth !== false) {
      // Token bị thu hồi/hết hạn sớm → lấy token mới, thử lại đúng 1 lần.
      this.token = null;
      res = await this.fetchWithTimeout(path, await build());
    }
    return res;
  }

  private hasCredentials(): boolean {
    return !!this.deps.clientId && !!this.deps.clientSecret;
  }

  /**
   * Playback/recording/media trên :8113 "công khai khi chưa bật phân quyền; bật rồi thì
   * cần playback:read" (OpenAPI HGVision). HGVision trường đã bật ⇒ không kèm token là 401
   * ("Máy chủ camera từ chối tài khoản kết nối"). Có client id/secret thì luôn kèm token.
   */
  private async mediaAuthHeaders(): Promise<Record<string, string>> {
    if (!this.hasCredentials()) return {};
    return { Authorization: `Bearer ${await this.accessToken()}` };
  }

  private async accessToken(): Promise<string> {
    if (this.token && Date.now() < this.tokenExpiresAt) return this.token;

    const res = await this.fetchWithTimeout('/api/oauth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        grant_type: 'client_credentials',
        client_id: this.deps.clientId,
        client_secret: this.deps.clientSecret,
      }),
    });
    if (!res.ok) throw await this.toError(res);

    const body = (await res.json()) as {
      access_token: string;
      expires_in: number;
      scope?: string;
    };
    this.token = body.access_token;
    this.tokenExpiresAt =
      Date.now() + body.expires_in * 1000 - TOKEN_REFRESH_MARGIN_MS;
    this.scopes = (body.scope ?? '').split(' ').filter(Boolean);
    return this.token;
  }

  private async fetchWithTimeout(
    path: string,
    init: RequestInit,
    base: string = this.deps.baseUrl,
  ): Promise<Response> {
    if (!base) {
      throw new HgvisionError('HGVISION_BASE_URL chưa cấu hình.', 0);
    }
    try {
      return await fetch(new URL(path, base), {
        ...init,
        signal: AbortSignal.timeout(this.deps.timeoutMs),
      });
    } catch (e) {
      throw new HgvisionError(
        `Không kết nối được HGVision: ${e instanceof Error ? e.message : 'unknown'}`,
        0,
      );
    }
  }

  /** Lỗi HGVision: {error} hoặc OAuth {error, error_description}. */
  private async toError(res: Response): Promise<HgvisionError> {
    let detail = '';
    try {
      const body = (await res.json()) as Record<string, unknown>;
      const main = body.error_description ?? body.error;
      detail = typeof main === 'string' ? main : '';
      // Kèm chi tiết để biết trường nào sai / thiếu scope nào (không chứa token).
      const extra = ['required_scope', 'details', 'errors', 'message']
        .filter((k) => body[k] !== undefined && body[k] !== main)
        .map((k) => `${k}=${JSON.stringify(body[k])}`)
        .join(' ');
      if (extra) detail = detail ? `${detail} (${extra})` : extra;
    } catch {
      // body không phải JSON — chỉ dùng status.
    }
    return new HgvisionError(
      `HGVision HTTP ${res.status}${detail ? `: ${detail}` : ''}`,
      res.status,
    );
  }
}
