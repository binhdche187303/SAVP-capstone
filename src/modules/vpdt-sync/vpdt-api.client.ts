/**
 * Client API Văn phòng điện tử UEL (VPĐT).
 * GET {baseUrl}/modules/UEL/api.ashx?name=lichcoquan&from=yyyy-MM-dd&to=yyyy-MM-dd
 * Header Authorization: Bearer {token}. 400 = tham số sai, 403 = token thiếu quyền.
 */

/**
 * 1 lịch trong `lichcoquan` (nguyên dạng VPĐT; Users/Resources là chuỗi JSON).
 * API còn trả RequiredViewerRole (chỉ thành viên mới được mở cuộc họp): không cần đọc, vì SAVP
 * vốn chỉ cho người trong cuộc họp và quản trị mở cuộc họp.
 */
export interface VpdtRawEvent {
  GroupCode: string | null;
  EventId: number;
  CreatedDate: string | null;
  UpdatedDate: string | null;
  Title: string | null;
  StartDate: string;
  EndDate: string | null;
  Location: string | null;
  Organizer: string | null;
  Participant: string | null;
  NotifyUsers: string | null;
  Resources: string | null;
  IsCancelled: boolean | null;
  Users: string | null;
  SubParticipant: string | null;
  /** Mã cán bộ của thư ký (bổ sung 24/12/2026); phần lớn lịch để null. */
  OrganizingUsers?: unknown;
}

export interface VpdtRawUser {
  UserId: number;
  Status: number;
  GroupId: number;
  UserName: string;
  FirstName: string | null;
  LastName: string | null;
  FromUser: string | null;
  FromUserId: number | null;
}

export interface VpdtApiClientDeps {
  baseUrl: string;
  token: string;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
}

export class VpdtApiError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
  ) {
    super(message);
    this.name = 'VpdtApiError';
  }
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export class VpdtApiClient {
  private readonly fetchFn: typeof fetch;

  constructor(private readonly deps: VpdtApiClientDeps) {
    this.fetchFn = deps.fetchFn ?? fetch;
  }

  get configured(): boolean {
    return !!this.deps.baseUrl && !!this.deps.token;
  }

  /** Lịch cơ quan trong [from, to] (yyyy-MM-dd, to > from). */
  async lichCoQuan(from: string, to: string): Promise<VpdtRawEvent[]> {
    if (!this.configured) {
      throw new VpdtApiError('Chưa cấu hình VPDT_BASE_URL / VPDT_API_TOKEN', null);
    }
    if (!DATE_RE.test(from) || !DATE_RE.test(to) || to <= from) {
      throw new VpdtApiError(`Khoảng ngày không hợp lệ: ${from} → ${to}`, null);
    }
    const url =
      `${this.deps.baseUrl.replace(/\/+$/, '')}/modules/UEL/api.ashx` +
      `?name=lichcoquan&from=${from}&to=${to}`;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.deps.timeoutMs ?? 30000);
    let res: Response;
    try {
      res = await this.fetchFn(url, {
        method: 'GET',
        headers: { Accept: 'application/json', Authorization: `Bearer ${this.deps.token}` },
        signal: ctrl.signal,
      });
    } catch (e) {
      const aborted = (e as Error).name === 'AbortError';
      throw new VpdtApiError(
        aborted ? 'VPĐT không phản hồi (timeout)' : `Không gọi được VPĐT: ${(e as Error).message}`,
        null,
      );
    } finally {
      clearTimeout(timer);
    }
    const text = await res.text();
    let body: any = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      /* body không phải JSON */
    }
    if (!res.ok) {
      const msg = body?.error ?? text.slice(0, 200) ?? res.statusText;
      throw new VpdtApiError(`VPĐT trả HTTP ${res.status}: ${msg}`, res.status);
    }
    if (!body || !Array.isArray(body.lichcoquan)) {
      throw new VpdtApiError('VPĐT trả dữ liệu không đúng dạng (thiếu khoá lichcoquan)', res.status);
    }
    return body.lichcoquan as VpdtRawEvent[];
  }
}
