import { realCameraJoin, realCameraSelect } from '../utils/real-camera.sql.js';
import { Injectable, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  filterValues,
  type FilterSelection,
} from '../../../common/utils/filter-selection.js';
import { ShortCache } from '../../../common/utils/short-cache.util.js';
import type {
  FacetCounts,
  IdentityStatus,
  RoomAccessLogEventDto,
  RoomAccessLogResponseDto,
} from '../dto/room-access-log-response.dto.js';

interface AccessLogRow {
  id: string;
  event_time: Date | string;
  user_id: string | null;
  full_name: string | null;
  avatar_url: string | null;
  email: string | null;
  department_name: string | null;
  room_id: string | null;
  room_name: string | null;
  direction: string | null;
  match_state: string | null;
  similarity: string | null;
  meeting_id: string | null;
  meeting_title: string | null;
  device_id: string | null;
  device_code: string | null;
  device_name: string | null;
  zone_name: string | null;
  group_names: string[] | null;
}

interface RoomRow {
  room_name: string;
}

/** Một lượt trong ngày, chỉ gồm cột cần để đếm, lọc và chia trang. */
interface ScanRow {
  id: string;
  at_ms: string;
  room_id: string | null;
  direction: string | null;
  is_matched: boolean | null;
  is_unmatched: boolean | null;
  is_stranger: boolean;
  has_score: boolean;
}

export interface RoomAccessLogQueryOptions {
  roomIds?: string[];
  date?: string;
  meetingId?: string;
  page?: number;
  limit?: number;
  search?: string;
  direction?: FilterSelection;
  status?: FilterSelection<IdentityStatus>;
  sortOrder?: 'asc' | 'desc';
  /** Chia trang theo nhóm "nhiều người cùng lúc" (một nhóm = một dòng) thay vì theo lượt. */
  grouped?: boolean;
}

const FACE_EVENT_TYPES = ['ivss_face_event', 'camera_face_event'];
/** Cùng phòng, cùng hướng, cách lượt đầu nhóm không quá 3 giây = nhiều người trong một khung hình. */
const GROUP_WINDOW_MS = 3000;
/** Trang tự làm mới mỗi vài giây và người xem lật trang liên tục: dùng chung một lần quét. */
const SCAN_CACHE_MS = 2000;
/** Múi giờ nghiệp vụ — dùng cho CẢ mặc định `date` lẫn biên ngày trong SQL. */
const BUSINESS_TIMEZONE = 'Asia/Ho_Chi_Minh';
const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 20;

/**
 * IvssRoomAccessLogService (RAL-001 / Màn 2) — nhật ký ra/vào theo NGÀY, cho MỘT PHÒNG
 * hoặc TOÀN HỆ THỐNG (ALS-002: `roomId` null → không lọc phòng).
 *
 * Khác Màn 1 (`IvssPresenceQueryService`, góc nhìn theo CUỘC HỌP): ở đây lấy MỌI
 * event nhận diện khuôn mặt trong ngày, KỂ CẢ người không dự họp nào và event chưa
 * khớp danh tính — phục vụ giám sát an ninh.
 *
 * 100% READ-ONLY: không ghi DB, không gọi bridge, không emit WS.
 * SEC-03 bind tham số. SEC-01 KHÔNG lộ ảnh (payload chỉ metadata).
 */
@Injectable()
export class IvssRoomAccessLogService {
  private readonly scans = new ShortCache<ScanRow[]>(SCAN_CACHE_MS);

  constructor(private readonly dataSource: DataSource) {}

  /**
   * YYYY-MM-DD của HÔM NAY THEO GIỜ VIỆT NAM — dùng khi client không truyền `date`.
   *
   * ⚠ KHÔNG dùng getFullYear/getMonth/getDate: chúng theo timezone TIẾN TRÌNH NODE.
   * EC2 chạy UTC ⇒ trong khoảng 00:00–07:00 giờ VN, bản cũ trả về NGÀY HÔM QUA.
   * Cùng bản chất lỗi timezone đã sửa ở biên ngày SQL bên dưới.
   *
   * Dùng Intl.DateTimeFormat('en-CA') — 'en-CA' cho ra sẵn dạng YYYY-MM-DD. Mirror
   * pattern có sẵn ở room-usage-dashboard.service.ts:285 và facegate-time.util.ts:13
   * (tránh cộng tay +7h, vốn sai với code DST-aware).
   */
  private todayStr(): string {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: BUSINESS_TIMEZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  }

  /**
   * [ALS-002] "Người lạ" = KHÔNG nhận diện được danh tính (userId null) —
   * KHÔNG phải "vào phòng không có lịch" (unmatched_location vẫn CÓ userId,
   * chỉ sai phòng/ngoài giờ họp, người quen chứ không lạ).
   */
  private isStranger(userId: string | null): boolean {
    return userId === null;
  }

  /**
   * [ALS-002] Ngữ nghĩa CŨ của isStranger — giữ lại dưới tên `isUnmatched` để FE
   * đang đọc field cũ không vỡ. Xem doc trong room-access-log-response.dto.ts.
   */
  private isUnmatched(matchState: string | null): boolean {
    return typeof matchState === 'string' && matchState.startsWith('unmatched');
  }

  /**
   * @param roomId null → toàn hệ thống (GET /ivss/access-log); có giá trị → 1 phòng
   *               (GET /ivss/rooms/:roomId/access-log, kiểm tồn tại trước).
   */
  async getRoomAccessLog(
    roomId: string | null,
    options: RoomAccessLogQueryOptions = {},
  ): Promise<RoomAccessLogResponseDto> {
    const day = options.date ?? this.todayStr();
    const meetingId = options.meetingId ?? null;
    const page = options.page ?? DEFAULT_PAGE;
    const limit = options.limit ?? DEFAULT_LIMIT;
    const search = options.search?.trim() ? options.search.trim() : null;

    let roomName: string | null = null;
    if (roomId) {
      // Phòng phải tồn tại (loại soft-delete) — mirror cách RoomStatusService kiểm.
      const rooms: RoomRow[] = await this.dataSource.manager.query(
        `SELECT room_name FROM rooms WHERE id = $1 AND deleted_at IS NULL LIMIT 1`,
        [roomId],
      );
      if (!rooms[0]) {
        throw new NotFoundException({
          code: 'ROOM_NOT_FOUND',
          message: 'Room not found.',
        });
      }
      roomName = rooms[0].room_name ?? null;
    }

    // LEFT JOIN users: event chưa khớp danh tính có payload_json->>'userId' = NULL
    // (hoặc uid lạ) → full_name null, KHÔNG loại dòng khỏi kết quả (trừ khi có `search`,
    // vì lọc theo tên thì dòng không có tên hiển nhiên không khớp).
    //
    // Biên ngày: [00:00, 24:00) GIỜ VIỆT NAM, KHÔNG phụ thuộc timezone phiên DB.
    // ⚠ RDS production chạy UTC. Để `$1::date` trần thì "ngày 28/7" bị hiểu là
    // 00:00→24:00 UTC = 07:00 sáng 28 → 07:00 sáng 29 giờ VN ⇒ event buổi tối giờ VN
    // rơi nhầm sang ngày hôm sau.
    //
    // ⚠⚠ BẮT BUỘC có `::timestamp` trước `AT TIME ZONE`. Thiếu nó, Postgres ép
    // `date` → `timestamptz` rồi `AT TIME ZONE` chạy CHIỀU NGƯỢC (timestamptz →
    // wall-time), trả `timestamp without time zone` = '2026-07-29 07:00:00' ⇒ biên
    // lệch +7h SAI HƯỚNG, còn tệ hơn bản gốc. Có `::timestamp` thì phép đổi đúng
    // chiều: '00:00 ngày đó giờ VN' → timestamptz '2026-07-28 17:00:00+00'.
    // Đã nghiệm thu bằng psql với SET TIME ZONE 'UTC'.
    const scanned = await this.scans.get(
      JSON.stringify([day, roomId, search, meetingId, options.roomIds ?? []]),
      () => this.scanDay(day, roomId, search, meetingId, options.roomIds),
    );

    const directions = filterValues(options.direction);
    const statuses = filterValues(options.status);
    const byDirection = (e: ScanRow) =>
      !directions.length || directions.includes(e.direction ?? '');
    const byStatus = (e: ScanRow) =>
      !statuses.length || statuses.includes(statusOf(e));
    const filtered = scanned.filter((e) => byDirection(e) && byStatus(e));
    if (options.sortOrder === 'asc') filtered.reverse();

    // Cắt trang trước, rồi mới đọc tên người/phòng/camera cho đúng các lượt của trang.
    const units = options.grouped
      ? groupSimultaneous(filtered)
      : filtered.map((e) => [e]);
    const ids = units
      .slice((page - 1) * limit, page * limit)
      .flat()
      .map((e) => e.id);
    const rows = await this.loadDetails(ids);

    const events: RoomAccessLogEventDto[] = rows.map((r) => {
      const similarity = r.similarity === null ? null : Number(r.similarity);
      return {
        id: r.id,
        eventTime: new Date(r.event_time).toISOString(),
        userId: r.user_id ?? null,
        fullName: r.full_name ?? null,
        user: r.user_id
          ? {
              avatarUrl: r.avatar_url ?? null,
              email: r.email ?? null,
              department: r.department_name ?? null,
            }
          : null,
        roomId: r.room_id ?? null,
        roomName: r.room_name ?? null,
        direction: r.direction ?? null,
        matchState: r.match_state ?? null,
        similarity: Number.isFinite(similarity) ? similarity : null,
        meetingId: r.meeting_id ?? null,
        meetingTitle: r.meeting_title ?? null,
        deviceId: r.device_id ?? null,
        deviceCode: r.device_code ?? null,
        deviceName: r.device_name ?? null,
        zoneName: r.zone_name ?? null,
        groupNames: r.group_names ?? [],
        isStranger: this.isStranger(r.user_id),
        isUnmatched: this.isUnmatched(r.match_state),
      };
    });

    return {
      roomId,
      roomName,
      date: day,
      totalEvents: scanned.length,
      matchedCount: scanned.filter((e) => e.is_matched).length,
      unmatchedCount: scanned.filter((e) => e.is_unmatched).length,
      statusCounts: {
        matched: 0,
        unmatched: 0,
        stranger: 0,
        ...countBy(scanned, statusOf, false),
      },
      facets: {
        direction: countBy(scanned.filter(byStatus), (e) => e.direction),
        status: countBy(scanned.filter(byDirection), statusOf),
      },
      filteredEvents: filtered.length,
      multiPersonGroups: options.grouped
        ? units.filter((g) => g.length > 1).length
        : 0,
      hasSimilarity: filtered.some((e) => e.has_score),
      pagination: {
        page,
        limit,
        total: units.length,
        totalPages: limit > 0 ? Math.ceil(units.length / limit) : 0,
      },
      events,
    };
  }

  /** Mọi lượt của một ngày theo bộ lọc chính, mới nhất trước. */
  private scanDay(
    day: string,
    roomId: string | null,
    search: string | null,
    meetingId: string | null,
    roomIds?: string[],
  ): Promise<ScanRow[]> {
    const params: unknown[] = [day, roomId, search, meetingId];
    // Mỗi loại sự kiện một nhánh có đủ mốc giờ: gộp thành ANY(...) thì không dùng được chỉ mục
    // riêng của từng loại (partial index theo event_type).
    const inDay = FACE_EVENT_TYPES.map(
      (type) => `(e.event_type = '${type}'
              AND e.event_time >= ($1::date::timestamp AT TIME ZONE '${BUSINESS_TIMEZONE}')
              AND e.event_time <  (($1::date + interval '1 day')::timestamp AT TIME ZONE '${BUSINESS_TIMEZONE}'))`,
    ).join(' OR ');
    let roomsSql = '';
    if (roomIds?.length) {
      params.push(roomIds);
      roomsSql = ` AND COALESCE(e.room_id, dv.room_id) = ANY($${params.length}::uuid[])`;
    }
    return this.dataSource.manager.query(
      `SELECT e.id,
              floor(EXTRACT(EPOCH FROM e.event_time) * 1000)::text AS at_ms,
              COALESCE(e.room_id, dv.room_id)                 AS room_id,
              e.payload_json->>'direction'                    AS direction,
              e.payload_json->>'matchState' = 'matched'       AS is_matched,
              e.payload_json->>'matchState' LIKE 'unmatched%' AS is_unmatched,
              e.payload_json->>'userId' IS NULL               AS is_stranger,
              e.payload_json->>'similarity' IS NOT NULL       AS has_score
         FROM iot_device_events e
         LEFT JOIN users u
                ON u.id = NULLIF(e.payload_json->>'userId', '')::uuid
         LEFT JOIN iot_devices dv ON dv.id = e.device_id
        WHERE (${inDay})
          AND ($2::uuid IS NULL OR COALESCE(e.room_id, dv.room_id) = $2::uuid)
          AND ($3::text IS NULL OR u.full_name ILIKE '%' || $3::text || '%')
          AND ($4::uuid IS NULL OR e.meeting_id = $4::uuid)${roomsSql}
          -- Đây là nhật ký ra/vào PHÒNG: camera cổng, thang máy, hành lang không thuộc phòng nào thì bỏ.
          AND COALESCE(e.room_id, dv.room_id) IS NOT NULL
        ORDER BY e.event_time DESC, e.id DESC`,
      params,
    );
  }

  /** Tên người, phòng, camera, cuộc họp của đúng các lượt cần hiện, theo thứ tự `ids`. */
  private async loadDetails(ids: string[]): Promise<AccessLogRow[]> {
    if (ids.length === 0) return [];
    const rows: AccessLogRow[] = await this.dataSource.manager.query(
      `SELECT e.id,
              e.event_time,
              e.payload_json->>'userId'     AS user_id,
              u.full_name                   AS full_name,
              u.avatar_url                  AS avatar_url,
              u.email                       AS email,
              d.department_name             AS department_name,
              COALESCE(e.room_id, dv.room_id) AS room_id,
              r.room_name                   AS room_name,
              e.payload_json->>'direction'  AS direction,
              e.payload_json->>'matchState' AS match_state,
              e.payload_json->>'similarity' AS similarity,
              e.meeting_id                  AS meeting_id,
              (SELECT mt.title FROM meetings mt WHERE mt.id = e.meeting_id) AS meeting_title,
              ${realCameraSelect('rc', 'dv')},
              zn.zone_name                  AS zone_name,
              (SELECT array_agg(cg.group_name ORDER BY cg.group_name)
                 FROM camera_group_members cgm JOIN camera_groups cg ON cg.id = cgm.group_id
                WHERE cgm.device_id = COALESCE(rc.id, e.device_id)) AS group_names
         FROM iot_device_events e
         LEFT JOIN users u
                ON u.id = NULLIF(e.payload_json->>'userId', '')::uuid
         LEFT JOIN departments d ON d.id = u.department_id
         LEFT JOIN iot_devices dv ON dv.id = e.device_id
         LEFT JOIN rooms r ON r.id = COALESCE(e.room_id, dv.room_id)
         LEFT JOIN zones zn ON zn.id = COALESCE(e.zone_id, dv.zone_id) AND zn.deleted_at IS NULL${realCameraJoin('rc', 'e.payload_json', 'dv')}
        WHERE e.id = ANY($1::uuid[])`,
      [ids],
    );
    const byId = new Map(rows.map((r) => [r.id, r]));
    return ids.flatMap((id) => byId.get(id) ?? []);
  }
}

function statusOf(e: ScanRow): IdentityStatus {
  if (e.is_stranger) return 'stranger';
  return e.is_unmatched ? 'unmatched' : 'matched';
}

/** Số lượt theo từng giá trị; khóa '' là tổng (lựa chọn "Tất cả"). */
function countBy(
  rows: ScanRow[],
  valueOf: (e: ScanRow) => string | null,
  withTotal = true,
): FacetCounts {
  const counts: FacetCounts = withTotal ? { '': rows.length } : {};
  for (const e of rows) {
    const v = valueOf(e);
    if (v) counts[v] = (counts[v] ?? 0) + 1;
  }
  return counts;
}

function groupSimultaneous(rows: ScanRow[]): ScanRow[][] {
  const groups: ScanRow[][] = [];
  for (const e of rows) {
    const last = groups[groups.length - 1];
    const head = last?.[0];
    if (
      head &&
      head.room_id === e.room_id &&
      head.direction === e.direction &&
      Math.abs(Number(head.at_ms) - Number(e.at_ms)) <= GROUP_WINDOW_MS
    ) {
      last.push(e);
    } else {
      groups.push([e]);
    }
  }
  return groups;
}
