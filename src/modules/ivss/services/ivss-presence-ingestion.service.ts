import { GateAccessLogService } from '../../zones/services/gate-access-log.service.js';
import { GateLogPairingService } from '../../zones/services/gate-log-pairing.service.js';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import type {
  IvssEventHandlerPort,
  IvssFaceEvent,
} from '../../../common/ports/ivss-event-hook.js';
import { WebsocketService } from '../../websocket/websocket.service.js';
import { ZonePresenceWriterService } from '../../zones/services/zone-presence-writer.service.js';
import { StorageService } from '../../storage/storage.service.js';
import { RestrictedZoneIntrusionService } from '../../restricted-zone/services/restricted-zone-intrusion.service.js';
import { saveEventSnapshot } from '../../../common/utils/save-event-snapshot.util.js';
import { getAttendanceLateGraceMinutes } from '../../attendance/utils/get-late-grace-minutes.util.js';
import {
  CAMERA_RECORD_FILTER,
  insertAttendanceOnce,
} from '../../attendance/utils/insert-attendance-once.util.js';
import {
  IVSS_CHANNEL_PRESENCE_ZONE_MAP_KEY,
  type PresenceSkippedReason,
} from '../constants/zone-presence.constant.js';
import { IvssPresenceConfigService } from './ivss-presence-config.service.js';
import { VISITOR_FACE_EVENT_HOOK, type VisitorFaceEventHook } from '../../../common/ports/visitor-face-event-hook.js';

/** Subfolder storage cho snapshot ảnh sự kiện IVSS (mọi matchState có imageBase64). */
const SNAPSHOT_FOLDER = 'stranger-snapshots';
/** media_files.related_entity_type cho snapshot lưu từ luồng IVSS ingestion. */
const SNAPSHOT_RELATED_ENTITY_TYPE = 'ivss_device_event';

interface IdRow {
  id: string;
}
interface UserRow {
  user_id: string;
}
interface ConfigRow {
  config_json: Record<string, unknown> | null;
}
interface FullNameRow {
  full_name: string | null;
}

/** IRP-001 (#40): payload realtime đẩy về client — SEC-01/C4 KHÔNG szUid/imageBase64/similarity. */
interface PresenceBroadcast {
  meetingId: string;
  roomId: string;
  userId: string;
  fullName: string | null;
  direction: Direction;
  matchState: 'matched';
  at: string;
}

const IVSS_PRESENCE_EVENT = 'ivss.presence';
const IVSS_MEETING_ROOM = (meetingId: string): string =>
  `ivss:meeting:${meetingId}`;
// B2 (Zone realtime, gate ZONE_REALTIME_ENABLED) — mirror IVSS_PRESENCE_EVENT/
// IVSS_MEETING_ROOM ở trên, room/channel MỚI HOÀN TOÀN, KHÔNG liên quan
// ivss:subscribe cũ (không auth). Auth thật nằm ở EventsGateway#handleZoneSubscribe.
const ZONE_PRESENCE_EVENT = 'zone.presence.updated';
const ZONE_ROOM = (zoneId: string): string => `zone:${zoneId}`;

type Direction = 'enter' | 'leave' | 'seen';
type MatchState =
  | 'matched'
  | 'unmatched_identity'
  | 'unmatched_location'
  | 'unmatched_both';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BRIDGE_DEVICE_CODE = 'IVSS-BRIDGE';
const BRIDGE_DEVICE_TYPE = 'ivss_bridge';
const SKEW_MS = 7 * 24 * 60 * 60 * 1000; // 1h
// [FIX 2026-08-17] Dedupe spam: camera bắn nhiều frame liên tục cho CÙNG 1 lần
// xuất hiện (không phải regression — thiếu sót thiết kế từ đầu, event log
// KHÔNG có time-window nào trước đây). 8s nằm giữa khoảng đề xuất 5-10s.
/** Một người qua cổng sinh nhiều sự kiện khuôn mặt ⇒ gộp thành 1 lượt trong khoảng này. */
const FACE_GATE_DEDUP_SECONDS = 120;
const DEDUP_WINDOW_MS = 8000;
// eventAction biết → direction. VERIFY-LIVE owed: tập giá trị thực bridge gửi.
const ENTER_ACTIONS = new Set(['enter', 'in', '1']);
const LEAVE_ACTIONS = new Set(['leave', 'out', 'exit', '2']);

/**
 * IvssPresenceIngestionService (IPI-001 #38+#39) — handler thật cho IVSS_EVENT_HANDLER.
 *
 * onFaceEvent: resolve identity (szUid→user, source='ivss'+deleted_at) + location (channel→room
 * qua system_configs[ivss.channel_room_map]) + meeting best-effort → persist per-identity event vào
 * iot_device_events (device=bridge, event_type='ivss_face_event', source_protocol='ivss') — OQ-1 né migration.
 *
 * C5: matchState (matched|unmatched_identity|unmatched_location|unmatched_both) TÁCH khỏi direction
 *     (enter/leave/seen theo eventAction, độc lập). processed_status='processed' chỉ khi matched.
 * OQ-5: unmatched VẪN persist (debuggable). C3: utc rác → fallback receivedAt. C1: event_type distinct
 *     ('ivss_face_event') → KHÔNG nhiễm query face_verify/face_stranger/occupancy.
 * SEC-01 KHÔNG lưu/log imageBase64. SEC-03 bind tham số + validate channel-map uuid.
 * Handler KHÔNG throw (webhook always-ack #36). ARCH-01 qua port, KHÔNG NetSDK.
 */
@Injectable()
export class IvssPresenceIngestionService implements IvssEventHandlerPort {
  private readonly logger = new Logger(IvssPresenceIngestionService.name);
  // IRP-001 (#40) C1/B1: gate broadcast realtime — default OFF (mirror SCHEDULER_*_ENABLED).
  private readonly realtimeEnabled: boolean;
  // B2 (Zone realtime): gate riêng, ĐỘC LẬP với realtimeEnabled (IVSS meeting) —
  // default OFF, bật qua ZONE_REALTIME_ENABLED khi đã kiểm thử xong zone:subscribe.
  private readonly zoneRealtimeEnabled: boolean;

  constructor(
    private readonly dataSource: DataSource,
    private readonly websocketService: WebsocketService,
    private readonly configService: ConfigService,
    private readonly zonePresenceWriter: ZonePresenceWriterService,
    private readonly storageService: StorageService,
    private readonly restrictedZoneIntrusionService: RestrictedZoneIntrusionService,
    private readonly ivssPresenceConfigService: IvssPresenceConfigService,
    // VIS-BE-001: phân hệ Khách (tùy chọn — không có thì bỏ qua). Hook KHÔNG ném lỗi, không chặn webhook.
    @Optional() @Inject(VISITOR_FACE_EVENT_HOOK) private readonly visitorHook?: VisitorFaceEventHook,
    @Optional() private readonly gateAccessLogService?: GateAccessLogService,
    @Optional() private readonly gateLogPairingService?: GateLogPairingService,
  ) {
    this.realtimeEnabled = this.configService.get<boolean>(
      'IVSS_REALTIME_ENABLED',
      false,
    );
    this.zoneRealtimeEnabled = this.configService.get<boolean>(
      'ZONE_REALTIME_ENABLED',
      false,
    );
  }

  async onFaceEvent(evt: IvssFaceEvent): Promise<void> {
    try {
      const deviceId = await this.resolveBridgeDeviceId();
      if (!deviceId) {
        this.logger.warn(
          'IVSS bridge device không tồn tại — skip ingest (chưa enroll #37?).',
        );
        return;
      }

      const szUid = evt.personUid;
      let userId = await this.resolveUser(szUid);
      // [FIX 2026-08-11, Phần B, Case 5] similarity thấp hơn ngưỡng cấu hình → KHÔNG
      // coi là khớp danh tính thật. Null-hoá userId NGAY TẠI ĐÂY (trước matchStateOf,
      // payload, writeAppearEvent, evaluateZoneEventNow, broadcastPresence) để mọi
      // nhánh phía sau tự nhiên coi như "không nhận ra người" — KHÔNG sửa chữ ký/logic
      // matchStateOf(). evt.similarity=null (bridge không gửi/SDK không trả) → GIỮ
      // NGUYÊN hành vi cũ, không áp ngưỡng (không đủ căn cứ để từ chối).
      if (evt.similarity != null) {
        const { minSimilarityThreshold } =
          await this.ivssPresenceConfigService.getValues();
        if (evt.similarity < minSimilarityThreshold) {
          this.logger.warn(
            `IVSS event similarity ${evt.similarity} < ngưỡng ${minSimilarityThreshold} (channel=${evt.channelId} szUid=${szUid}) — không coi là khớp danh tính.`,
          );
          userId = null;
        }
      }
      const roomId = await this.resolveRoom(evt.channelId);

      // [FIX 2026-08-15] Xác định sớm ngữ cảnh Zone (roomId null, nhưng channel có map zone
      // qua channel_presence_zone_map — camera Zone không map qua channel_room_map nên
      // roomId LUÔN null) để matchStateOf() không áp nhầm yêu cầu roomId/isParticipant
      // (chỉ có ý nghĩa cho phòng họp — xem matchStateOf() bên dưới). Đọc thêm 1 lần
      // channel_presence_zone_map ở đây (nhẹ, cùng kiểu query đã lặp lại nhiều lần trong
      // hàm này) — KHÔNG tái cấu trúc khối ZPW-001 (presenceZoneId/presenceSkipped) phía
      // dưới, vẫn giữ nguyên logic đó. Dual-map (channel có CẢ room_map lẫn presence_zone_
      // map) → roomId đã resolve non-null từ room_map → isZoneContext=false tự động, ưu
      // tiên hành vi Room (chặt hơn) khi cấu hình mơ hồ — khớp đúng cảnh báo "camera nên
      // một vai" đã có sẵn ở khối ZPW-001.
      const isZoneContext =
        !roomId &&
        !!(await this.getChannelPresenceZoneMap())[String(evt.channelId)];

      const { eventTime, utcFallback } = this.parseUtc(
        evt.utc,
        evt.allowHistorical === true,
      );
      let effectiveRoomId = roomId;
      let meetingId = roomId
        ? await this.resolveMeeting(roomId, eventTime, userId, evt.allowHistorical === true)
        : null;

      // Task B: direction ưu tiên channel-direction-map (camera nào thấy mặt) →
      // fallback eventAction (normalizeDirection) → 'seen'. C5: ĐỘC LẬP matchState.
      const directionMap = await this.getChannelDirectionMap();
      const direction =
        directionMap[String(evt.channelId)] ??
        this.normalizeDirection(evt.eventAction);
      // Nợ #3: chỉ điểm danh người THỰC SỰ thuộc cuộc họp đang diễn ra tại room đó.
      // meetingId null (không có họp lúc đi qua camera) → isParticipant=false → không matched.
      let isParticipant = false;
      if (userId && meetingId) {
        const pr: IdRow[] = await this.dataSource.manager.query(
          `SELECT id FROM meeting_participants
           WHERE meeting_id = $1 AND user_id = $2 LIMIT 1`,
          [meetingId, userId],
        );
        isParticipant = !!pr[0];
      }
      // Hỗ trợ camera kiêm nhiều phòng (vd: T1-5 phục vụ cả P. A102 + P. A114 qua
      // iot_devices.metadata_json.served_room_ids): nếu phòng chính không có cuộc họp
      // phù hợp cho người này thì kiểm tra thêm các phòng phụ được gán.
      // Chỉ chuyển sang phòng phụ khi người đó là thành viên cuộc họp ở đó, hoặc phòng chính
      // không có cuộc họp — không đổi cuộc họp của phòng chính lấy một cuộc họp người đó cũng
      // không tham gia. Từ đây mọi chỗ ghi (raw event, điểm danh, broadcast) dùng effectiveRoomId.
      if (roomId && (!meetingId || (userId && !isParticipant))) {
        const alt = await this.resolveServedRoomMeeting(
          roomId,
          eventTime,
          userId,
          evt.allowHistorical === true,
        );
        if (alt && (alt.isParticipant || !meetingId)) {
          effectiveRoomId = alt.roomId;
          meetingId = alt.meetingId;
          isParticipant = alt.isParticipant;
        }
      }
      const matchState = this.matchStateOf(
        userId,
        effectiveRoomId,
        isParticipant,
        isZoneContext,
      );
      // [PAUSE 2026-12-09] Tạm dừng ghi người lạ hoàn toàn (unmatched_both): toàn trường
      // chưa định danh khuôn mặt nên đụng ai cũng thành "người lạ" (~37k chờ xử lý/tuần) →
      // không kiểm soát được + nặng DB. Bỏ qua TRƯỚC khi lưu ảnh/insert. Hệ quả: các
      // sự kiện này cũng không vào hiện diện khu vực / xâm nhập vùng cấm. Bật lại bằng
      // env STRANGER_CAPTURE_ENABLED=true khi đã enroll khuôn mặt đủ diện rộng.
      if (
        matchState === 'unmatched_both' &&
        !this.configService.get<boolean>('STRANGER_CAPTURE_ENABLED', false)
      ) {
        return;
      }
      const processedStatus =
        matchState === 'matched' ? 'processed' : 'unmatched';

      // ZPW-001 (UC-109, A.1): QUYẾT ĐỊNH presence TRƯỚC INSERT — presenceSkipped vào payload
      // MỘT lần (KHÔNG UPDATE bù). Đường presence ĐỘC LẬP điểm danh phòng họp bên trên.
      const roomMap = await this.getChannelRoomMap();
      const presenceMap = await this.getChannelPresenceZoneMap();
      const chKey = String(evt.channelId);
      // A.2: WARN khi channel có KEY trong CẢ hai map (kiểm KEY, KHÔNG kiểm giá trị resolve).
      if (
        Object.prototype.hasOwnProperty.call(roomMap, chKey) &&
        Object.prototype.hasOwnProperty.call(presenceMap, chKey)
      ) {
        this.logger.warn(
          `channel ${evt.channelId} có trong CẢ room_map lẫn presence_zone_map — kiểm cấu hình, camera nên một vai.`,
        );
      }
      const presenceZoneId = presenceMap[chKey] ?? null;
      let presenceSkipped: PresenceSkippedReason | null = null;
      if (!presenceZoneId) presenceSkipped = 'zone_unmapped';
      // [FIX 2026-08-19] Bỏ skip theo userId==null (trước: 'unmatched_identity') — restricted-
      // zone-intrusion.isViolation() coi userId=null LÀ vi phạm (mirror Room, xem ZPW-001 §5.4
      // cũ đã lỗi thời), nhưng writer trước đây chặn không cho ghi nên isViolation() không bao
      // giờ nhận được input null để đánh giá. Giờ để userId=null đi tiếp tới writeAppearEvent()
      // — zone_presence_events.user_id vốn đã nullable ở DB, không cần migration.
      else if (utcFallback) presenceSkipped = 'bad_utc';
      else {
        const chk =
          await this.zonePresenceWriter.resolvePresenceZone(presenceZoneId);
        if (!chk.valid) presenceSkipped = chk.reason;
      }

      // Quyết định mới (2026-08-07): lưu ảnh cho MỌI event có imageBase64, bất kể
      // matchState (matched/unmatched_identity/unmatched_location/unmatched_both).
      // Gate cũ theo matchState (F-B) và theo zone-violation/restricted-hours (F-C)
      // đã bị bỏ — saveSnapshotSafe tự no-op (trả null) khi KHÔNG có ảnh.
      // SEC-01 vẫn giữ nguyên: ảnh KHÔNG bao giờ vào payload_json — chỉ media_files.id
      // (snapshotFileId) đi vào cột riêng snapshot_file_id.
      const snapshotFileId = await this.saveSnapshotSafe(evt.imageBase64);

      // SEC-01: KHÔNG imageBase64; szUid metadata-only.
      const payload = {
        szUid,
        userId,
        channelId: evt.channelId,
        roomId: effectiveRoomId,
        ...(effectiveRoomId !== roomId ? { cameraRoomId: roomId } : {}),
        meetingId,
        direction,
        matchState,
        eventActionRaw: evt.eventAction ?? null,
        similarity: evt.similarity ?? null,
        name: evt.name ?? null,
        utc: evt.utc,
        utcFallback,
        receivedAt: new Date().toISOString(),
        // ZPW-001: lý do skip presence (null nếu sẽ ghi appear). Nhánh B: link raw event
        // qua metadata_json.sourceEventId của zone_presence_events, KHÔNG cột event_id.
        presenceSkipped,
        // HGVision: để xem lại video / quỹ đạo của đúng lượt nhận diện (trang Lịch sử di chuyển).
        ...(evt.hgObjectId ? { hgObjectId: evt.hgObjectId } : {}),
        ...(evt.cameraName ? { cameraName: evt.cameraName } : {}),
        // Đường dẫn ảnh HGVision (không phải dữ liệu ảnh) — snapshot proxy khi không có snapshot_file_id.
        ...(evt.remoteImagePath ? { remoteImagePath: evt.remoteImagePath } : {}),
        ...(evt.remoteObjectImagePath ? { remoteObjectImagePath: evt.remoteObjectImagePath } : {}),
        ...(evt.firstSeenAt ? { firstSeenAt: evt.firstSeenAt } : {}),
        ...(evt.lastSeenAt ? { lastSeenAt: evt.lastSeenAt } : {}),
      };

      // [FIX 2026-08-17] Dedupe spam TRƯỚC INSERT — camera bắn nhiều frame liên tục
      // cho CÙNG 1 lần xuất hiện → nhiều row trùng trong RoomAccessLogs/ZoneManagement.
      // Khóa: channelId + szUid (RAW evt.personUid — KHÔNG dùng userId đã resolve, vì
      // userId có thể bị null-hoá bởi ngưỡng similarity dù szUid vẫn có giá trị thật,
      // xem Phần B Case 5 ở trên — dùng userId sẽ trộn "người quen bị null do similarity
      // thấp" lẫn "người lạ thật" không nhất quán). Người lạ (szUid null, sau fix Phần
      // A/B trước) → so khớp NULL-safe (`IS NOT DISTINCT FROM`), gộp theo channelId
      // trong cửa sổ — chấp nhận đánh đổi có thể gộp nhầm 2 người lạ khác nhau đứng sát
      // giờ CÙNG 1 channel (ưu tiên chống spam hơn phân biệt tuyệt đối từng người lạ).
      // iot_device_events cũng chưa từng có UNIQUE constraint nào (mọi migration trước
      // giờ chỉ ADD COLUMN + index thường) — thêm retroactive lên bảng ĐANG có dữ liệu
      // trùng thật (chính bug đang sửa) có rủi ro migration fail không cần thiết.
      //
      // [RACE FIX 2026-08-22] SELECT-precheck rời rạc (KHÔNG transaction) từng coi race
      // window "không đáng kể" — SAI, xác nhận bằng dữ liệu thật: 60 nhóm event trùng
      // TUYỆT ĐỐI cùng giây (channel+szUid+event_time) trong 7 ngày (2 request gần như
      // đồng thời, cả 2 cùng SELECT "không thấy trùng" TRƯỚC KHI request nào kịp INSERT
      // — SELECT và INSERT là 2 statement auto-commit rời rạc, không gì khoá 2 request
      // lại). Mirror ĐÚNG pattern đã chạy production tại
      // vehicle-resolve.service.ts:190-234 (RACE FIX bằng chứng thật 2026-08-08): bọc
      // SELECT-precheck + INSERT trong 1 `dataSource.transaction()`, khoá
      // pg_advisory_xact_lock theo channelId+szUid NGAY ĐẦU — 2 request CÙNG
      // channel+szUid giờ xếp hàng (transaction sau đợi transaction trước COMMIT rồi
      // mới SELECT, nên luôn THẤY được row vừa tạo). pg_advisory_XACT_lock (KHÔNG phải
      // advisory_lock thường) tự giải phóng khi transaction kết thúc (commit/rollback),
      // an toàn nếu exception giữa chừng, KHÔNG cần unlock tay. Khoá theo channelId+szUid
      // (mịn hơn vehicle-resolve chỉ khoá channelId) — 2 người KHÁC NHAU cùng 1 channel
      // cùng lúc KHÔNG bị chặn nhau, chỉ đúng 2 event TRÙNG người mới xếp hàng.
      // szUid null (người lạ hoàn toàn) → thế sentinel string TRƯỚC khi bind, KHÔNG
      // nối chuỗi có NULL trong SQL (`'x' || NULL` = NULL ⇒ hashtext/advisory_lock lỗi).
      // Không đổi SQL text của SELECT/INSERT — chỉ đổi đường gọi (`manager.query` thay
      // `this.dataSource.manager.query`) + bọc transaction/lock. Phần SAU (broadcast/
      // zonePresenceWriter/restrictedZoneIntrusion) GIỮ NGUYÊN ngoài transaction — đúng
      // nguyên tắc vehicle-resolve: chỉ bọc đúng đoạn merge-hoặc-insert.
      const lockKey = `ivss_face_dedup_${evt.channelId}_${szUid ?? '__stranger__'}`;
      const insertResult = await this.dataSource.transaction(async (manager) => {
        await manager.query(
          `SELECT pg_advisory_xact_lock(hashtext($1::text))`,
          [lockKey],
        );

        const dupRows: IdRow[] = await manager.query(
          `SELECT id FROM iot_device_events
           WHERE device_id = $1
             AND event_type = 'ivss_face_event'
             AND payload_json->>'channelId' = $2
             AND payload_json->>'szUid' IS NOT DISTINCT FROM $3
             AND event_time BETWEEN $4 AND $5
           ORDER BY event_time DESC LIMIT 1`,
          [
            deviceId,
            String(evt.channelId),
            szUid ?? null,
            new Date(eventTime.getTime() - DEDUP_WINDOW_MS),
            new Date(eventTime.getTime() + DEDUP_WINDOW_MS),
          ],
        );
        if (dupRows[0]) {
          return { skipped: true as const, dupId: dupRows[0].id };
        }

        // QĐ-4 (nhánh B): RETURNING id → sourceEventId (đi vào metadata presence, không cột).
        // F-B/F-E: snapshot_file_id THÊM Ở CUỐI danh sách cột — KHÔNG đổi vị trí các cột/tham
        // số cũ (payload_json vẫn param $5, processed_status vẫn param $6).
        // [FIX 2026-08-11, Zone Access Log đường B] zone_id THÊM Ở CUỐI ($8) — tái dùng ĐÚNG
        // presenceZoneId đã tính ở trên (dòng 173, từ channel_presence_zone_map), KHÔNG query
        // thêm, KHÔNG đổi logic resolve zone hiện có. NULL khi channel không map presence zone
        // (giữ nguyên hành vi cũ cho event không thuộc zone nào). Cột phục vụ RIÊNG
        // IvssZoneAccessLogService (đọc trực tiếp iot_device_events.zone_id) — KHÔNG đụng
        // presenceSkipped/matchState/writeAppearEvent ở trên/dưới.
        const insRows: IdRow[] = await manager.query(
          `INSERT INTO iot_device_events
             (device_id, room_id, meeting_id, event_type, event_time, source_protocol, severity, payload_json, processed_status, snapshot_file_id, zone_id)
           VALUES ($1, $2, $3, 'ivss_face_event', $4, 'ivss', 'info', $5::jsonb, $6, $7, $8)
           RETURNING id`,
          [
            deviceId,
            effectiveRoomId,
            meetingId,
            eventTime,
            JSON.stringify(payload),
            processedStatus,
            snapshotFileId,
            presenceZoneId,
          ],
        );
        return { skipped: false as const, sourceEventId: insRows[0]?.id ?? null };
      });

      if (insertResult.skipped) {
        this.logger.debug(
          `IVSS event dedupe: bỏ qua (channel=${evt.channelId} szUid=${szUid}) — đã có event trùng trong ${DEDUP_WINDOW_MS}ms (id=${insertResult.dupId}).`,
        );
        return;
      }
      const sourceEventId = insertResult.sourceEventId;

      // HGVision đổi định danh cho CÙNG một đối tượng (object_id) — vd gán 14.229 rồi sửa thành 07.255.
      // Bản ghi theo định danh cũ là nhận nhầm ⇒ gỡ, để hành trình/nhật ký người cũ không còn ảnh người khác.
      if (evt.hgObjectId && sourceEventId) {
        await this.supersedeChangedIdent(evt.hgObjectId, szUid ?? null, eventTime, sourceEventId);
      }

      // Camera ở cổng (ivss.channel_zone_map → khu vực loại gate): người được nhận diện ⇒ ghi lượt
      // vào/ra cổng như ANPR, để trang Hiện diện khuôn viên và báo cáo cổng có dữ liệu theo người.
      if (userId && matchState === 'matched') {
        void this.writeFaceGateLog(evt.channelId, userId, eventTime, deviceId, sourceEventId)
          .catch((e: unknown) => this.logger.warn(`face gate log lỗi (channel=${evt.channelId}): ${e instanceof Error ? e.message : 'unknown'}`));
      }

      // VIS-BE-001: khách đến làm việc — check-in/out, nhật ký cổng, cảnh báo. Fire-and-forget như nhánh restricted-zone.
      if (userId && this.visitorHook) {
        void this.visitorHook
          .onIvssFaceEvent({ userId, zoneId: presenceZoneId, direction, eventTime, similarity: evt.similarity ?? null, sourceEventId, deviceId })
          .catch((e: unknown) => this.logger.warn(`visitor hook lỗi (channel=${evt.channelId}): ${e instanceof Error ? e.message : 'unknown'}`));
      }

      if (matchState !== 'matched') {
        // OQ-5: log + metric (đếm qua log); vẫn đã persist row unmatched.
        this.logger.warn(
          `IVSS event ${matchState} (channel=${evt.channelId} szUid=${szUid}).`,
        );
      } else if (meetingId && effectiveRoomId && userId) {
        // Ghi điểm danh cuộc họp từ camera nhận diện (HGVision/IVSS) sang attendance_records
        // để đồng bộ với /meeting-attendance và /attendance-points (best-effort, không vỡ ingest).
        await this.recordMeetingAttendance({
          meetingId,
          roomId: effectiveRoomId,
          userId,
          deviceId,
          eventTime,
        });

        if (this.realtimeEnabled) {
          // IRP-001 (#40): broadcast SAU persist (OQ-7), chỉ matched + có họp (OQ-4/5).
          // C1 gate + C3 best-effort: broadcastPresence tự nuốt lỗi, KHÔNG vỡ ingest.
          await this.broadcastPresence({
            meetingId,
            roomId: effectiveRoomId,
            userId,
            direction,
            eventTime,
          });
        }
      }

      // ZPW-001 (UC-109, A.1): GHI presence SAU raw event + SAU nhánh điểm danh. Chỉ khi KHÔNG
      // skip (mọi presenceSkipped đã ở payload). try/catch NUỐT lỗi — KHÔNG vỡ điểm danh/ack.
      // [FIX 2026-08-19] Bỏ "&& userId" — userId=null (người lạ hoàn toàn) giờ VẪN ghi appear,
      // để restricted-zone-intrusion đánh giá được (xem comment ở presenceSkipped phía trên).
      if (!presenceSkipped && presenceZoneId) {
        try {
          const { presenceId } = await this.zonePresenceWriter.writeAppearEvent(
            {
              zoneId: presenceZoneId,
              userId,
              eventTime,
              deviceId,
              metadata: {
                channelId: evt.channelId,
                szUid,
                similarity: evt.similarity ?? null,
                sourceEventId,
              },
            },
          );

          // B2 (Zone realtime): broadcast SAU writeAppearEvent() đã commit xong
          // (presenceId đã có) — KHÔNG nằm trong transaction/lock của writer, KHÔNG
          // thể làm rollback lại ghi đã xong. broadcastZonePresence tự nuốt lỗi.
          if (this.zoneRealtimeEnabled) {
            this.broadcastZonePresence({
              zoneId: presenceZoneId,
              userId,
              direction,
              eventTime,
            });
          }

          // Đường TỨC THỜI (bên cạnh cron evaluateIntrusions() 5 phút — KHÔNG
          // thay thế, cron vẫn chạy làm lưới quét bù). try/catch RIÊNG — lỗi ở
          // đây KHÔNG được làm hỏng luồng ghi appear chính (always-ack #36).
          // Dedupe alert dựa vào AlertsService.recordAlert() có sẵn (UQ mở
          // theo alertType+zoneId) — cron quét lại event này sau đó chỉ bump
          // occurrenceCount, KHÔNG tạo alert thứ 2.
          // Đợt 2: fire-and-forget — KHÔNG để kiểm tra xâm nhập chặn luồng ingest IVSS.
          void this.restrictedZoneIntrusionService
            .evaluateZoneEventNow({
              zoneId: presenceZoneId,
              userId,
              eventTime,
              sourceTable: 'zone_presence_events',
              sourceRowId: presenceId,
            })
            .catch((e: unknown) =>
              this.logger.error(
                `restricted-zone intrusion check (immediate) failed (channel=${evt.channelId} szUid=${szUid}): ${
                  e instanceof Error ? e.message : 'unknown'
                }`,
              ),
            );
        } catch (e) {
          this.logger.error(
            `zone presence write failed (channel=${evt.channelId} szUid=${szUid}): ${
              e instanceof Error ? e.message : 'unknown'
            }`,
          );
        }
      }
    } catch (e) {
      // Webhook always-ack (#36) — handler KHÔNG throw.
      this.logger.error(
        `IVSS presence ingest failed: ${
          e instanceof Error ? e.message : 'unknown'
        }`,
      );
    }
  }

  /**
   * IRP-001 (#40): đẩy realtime presence về room ivss:meeting:<meetingId>.
   * B2/C3: TOÀN BỘ thân (query fullName + emit) trong try/catch → KHÔNG bao giờ throw
   * ra ngoài (không vỡ ingest, không floating-reject). C4/SEC-01: payload KHÔNG
   * szUid/imageBase64/similarity. SEC-03: query full_name bind tham số.
   */
  private async broadcastPresence(args: {
    meetingId: string;
    roomId: string;
    userId: string;
    direction: Direction;
    eventTime: Date;
  }): Promise<void> {
    try {
      const rows: FullNameRow[] = await this.dataSource.manager.query(
        `SELECT full_name FROM users WHERE id = $1 AND deleted_at IS NULL LIMIT 1`,
        [args.userId],
      );
      const payload: PresenceBroadcast = {
        meetingId: args.meetingId,
        roomId: args.roomId,
        userId: args.userId,
        fullName: rows[0]?.full_name ?? null,
        direction: args.direction,
        matchState: 'matched',
        at: args.eventTime.toISOString(),
      };
      this.websocketService.emitToRoom(
        IVSS_MEETING_ROOM(args.meetingId),
        IVSS_PRESENCE_EVENT,
        payload,
      );
    } catch (e) {
      // C3 best-effort: lỗi query/emit/gateway-down → log, KHÔNG throw, KHÔNG rollback persist.
      this.logger.warn(
        `IVSS realtime broadcast skipped: ${
          e instanceof Error ? e.message : 'unknown'
        }`,
      );
    }
  }

  /**
   * B2 (Zone realtime) — đẩy realtime "có sự kiện zone mới" về room
   * zone:<zoneId>, để ZoneManagement (FE) refetch ngay thay vì đợi polling.
   * Mirror broadcastPresence(): TOÀN BỘ thân trong try/catch → KHÔNG bao giờ
   * throw ra ngoài (không vỡ ingest). Gọi SAU writeAppearEvent() đã commit
   * xong (xem call site) — lỗi ở đây KHÔNG thể rollback ghi đã xong.
   * Payload tối giản (KHÔNG szUid/similarity/imageBase64, mirror SEC-01) —
   * FE chỉ dùng event này như tín hiệu "có gì mới", không render trực tiếp.
   */
  private broadcastZonePresence(args: {
    zoneId: string;
    userId: string | null;
    direction: Direction;
    eventTime: Date;
  }): void {
    try {
      this.websocketService.emitToRoom(ZONE_ROOM(args.zoneId), ZONE_PRESENCE_EVENT, {
        zoneId: args.zoneId,
        userId: args.userId,
        direction: args.direction,
        at: args.eventTime.toISOString(),
      });
    } catch (e) {
      this.logger.warn(
        `Zone realtime broadcast skipped: ${
          e instanceof Error ? e.message : 'unknown'
        }`,
      );
    }
  }

  /**
   * C5: 4 trạng thái khớp, tách khỏi direction.
   * Nợ #3: `matched` (Room) YÊU CẦU thêm `isParticipant` — nhận ra người + có room vẫn
   * chưa đủ. Người còn mặt trên IVSS (deprovision lỗi) nhưng KHÔNG thuộc meeting đang
   * diễn ra → 'unmatched_identity' → processed_status='unmatched' → KHÔNG được điểm danh.
   *
   * [FIX 2026-08-15] `isZoneContext` — Zone (lobby/hành lang/bãi xe...) KHÔNG có khái
   * niệm phòng họp/participant; camera Zone map qua channel_presence_zone_map nên
   * `roomId` LUÔN null (KHÔNG phải "chưa map được phòng" như Room) — áp nguyên yêu cầu
   * `roomId && isParticipant` của Room khiến MỌI sự kiện Zone, kể cả người quen nhận diện
   * đúng, không bao giờ ra được 'matched' (luôn rơi 'unmatched_location'). Ở Zone, chỉ
   * cần `userId` khớp là đủ 'matched' — 4 nhánh còn lại GIỮ NGUYÊN không đổi (Room không
   * bị ảnh hưởng, security fix c444853 vẫn nguyên vẹn khi isZoneContext=false).
   */
  private matchStateOf(
    userId: string | null,
    roomId: string | null,
    isParticipant: boolean,
    isZoneContext: boolean,
  ): MatchState {
    const matched = isZoneContext
      ? !!userId
      : !!(userId && roomId && isParticipant);
    if (matched) return 'matched';
    // Nhận ra người nhưng không có trong họp (hoặc không map được meeting).
    if (userId && roomId && !isParticipant) return 'unmatched_identity';
    if (!userId && !roomId) return 'unmatched_both';
    if (!userId) return 'unmatched_identity';
    return 'unmatched_location';
  }

  /** OQ-3 defensive: eventAction biết → enter/leave; lạ/thiếu → seen. */
  private normalizeDirection(action?: string): Direction {
    if (action) {
      const a = action.trim().toLowerCase();
      if (ENTER_ACTIONS.has(a)) return 'enter';
      if (LEAVE_ACTIONS.has(a)) return 'leave';
    }
    return 'seen';
  }

  /** C3: event live giới hạn lệch 1h; replay lịch sử được giữ timestamp gốc. */
  private parseUtc(
    raw: string,
    allowHistorical = false,
  ): { eventTime: Date; utcFallback: boolean } {
    const t = new Date(raw);
    if (
      !Number.isNaN(t.getTime()) &&
      (allowHistorical || Math.abs(Date.now() - t.getTime()) <= SKEW_MS)
    ) {
      return { eventTime: t, utcFallback: false };
    }
    return { eventTime: new Date(), utcFallback: true };
  }

  /**
   * F-B/F-C: lưu snapshot ảnh (nếu có) qua storageService + media_files — KHÔNG throw
   * (webhook always-ack #36): lỗi storage/DB chỉ log + trả null, KHÔNG được chặn persist
   * raw event. Không có ảnh (undefined/rỗng) → null, KHÔNG gọi storage.
   */
  private async saveSnapshotSafe(
    imageBase64: string | null | undefined,
  ): Promise<string | null> {
    if (!imageBase64) return null;
    try {
      return await saveEventSnapshot(this.dataSource, this.storageService, {
        imageBase64,
        folder: SNAPSHOT_FOLDER,
        relatedEntityType: SNAPSHOT_RELATED_ENTITY_TYPE,
      });
    } catch (e) {
      this.logger.warn(
        `snapshot save failed: ${e instanceof Error ? e.message : 'unknown'}`,
      );
      return null;
    }
  }

  private async resolveBridgeDeviceId(): Promise<string | null> {
    const rows: IdRow[] = await this.dataSource.manager.query(
      `SELECT id FROM iot_devices WHERE device_code = $1 AND device_type = $2 LIMIT 1`,
      [BRIDGE_DEVICE_CODE, BRIDGE_DEVICE_TYPE],
    );
    return rows[0]?.id ?? null;
  }

  /**
   * Nhận diện từ CẢ 3 nguồn mapping:
   * - 'ivss'     — person-sync group "1", vòng đời theo cuộc họp.
   * - 'portrait' — portrait-sync group "USERS", thường trực theo account/ảnh.
   * - 'hgvision' — device_person_id = face_ident trên HGVision (HgvisionModule).
   * Nguồn ghi giữ nguyên source riêng (khác vòng đời xóa); chỉ mở đường đọc.
   * ORDER BY để mapping mới nhất thắng khi 1 người có cả 2 nguồn (tránh phụ
   * thuộc thứ tự vật lý của bảng).
   */
  private async resolveUser(szUid: string | undefined): Promise<string | null> {
    // [FIX 2026-08-17] 0 candidate (người lạ hoàn toàn) → bridge gửi personUid
    // rỗng — không có gì để resolve, tránh round-trip DB vô ích.
    if (!szUid) return null;
    const rows: UserRow[] = await this.dataSource.manager.query(
      // Mã định danh HGVision = mã NV/SV ⇒ nếu cùng một mã có nhiều mapping (mapping cũ của người khác
      // chưa dọn, mã bị đổi...), ưu tiên người đang giữ ĐÚNG mã đó, bỏ tài khoản đã xoá.
      `SELECT m.user_id FROM device_user_mappings m
         JOIN users u ON u.id = m.user_id AND u.deleted_at IS NULL
       WHERE m.device_person_id = $1
         AND m.metadata_json->>'source' IN ('ivss', 'portrait', 'hgvision')
         AND m.deleted_at IS NULL
       ORDER BY (lower(trim(u.employee_code)) = lower(trim($1))) DESC NULLS LAST,
                m.last_synced_at DESC NULLS LAST, m.created_at DESC
       LIMIT 1`,
      [szUid],
    );
    return rows[0]?.user_id ?? null;
  }

  /**
   * Cùng object_id HGVision đã có sự kiện với định danh KHÁC ⇒ HGVision vừa sửa định danh; định
   * danh mới nhất là đúng. Xoá sự kiện theo định danh cũ cùng dữ liệu suy ra từ nó (hiện diện khu
   * vực, lượt cổng từ khuôn mặt). Điểm danh họp đã ghi (nếu có) giữ nguyên — chỉ ghi log để rà.
   * Lỗi chỉ ghi log, không chặn ingest.
   */
  private async supersedeChangedIdent(
    hgObjectId: string,
    szUid: string | null,
    eventTime: Date,
    keepId: string,
  ): Promise<void> {
    try {
      const old: Array<{ id: string; sz: string | null; uid: string | null }> =
        await this.dataSource.manager.query(
          `SELECT id, payload_json->>'szUid' AS sz, payload_json->>'userId' AS uid
             FROM iot_device_events
            WHERE event_type = 'ivss_face_event'
              AND event_time BETWEEN $3::timestamptz - interval '15 minutes' AND $3::timestamptz + interval '15 minutes'
              AND payload_json->>'hgObjectId' = $1
              AND payload_json->>'szUid' IS DISTINCT FROM $2
              AND id <> $4`,
          [hgObjectId, szUid, eventTime, keepId],
        );
      if (!old.length) return;
      const ids = old.map((o) => o.id);
      await this.dataSource.transaction(async (m) => {
        await m.query(
          `DELETE FROM zone_presence_events WHERE metadata_json->>'sourceEventId' = ANY($1::text[])`,
          [ids],
        );
        await m.query(
          `DELETE FROM gate_access_logs WHERE event_id = ANY($1::uuid[]) AND metadata_json->>'source' = 'face'`,
          [ids],
        );
        // Cảnh báo an ninh đang trỏ vào sự kiện cũ ⇒ chuyển sang sự kiện thay thế (cùng lượt, ảnh
        // còn), bỏ lượt trùng — nếu không cảnh báo sẽ trỏ vào sự kiện đã xoá và hiện "Không có ảnh".
        // Tổng số lượt giảm đúng bằng số lượt trùng bị bỏ, để khớp với danh sách.
        await m.query(
          `UPDATE security_alerts sa
              SET source_event_id = CASE WHEN sa.source_event_id = ANY($1::uuid[]) THEN $2::uuid ELSE sa.source_event_id END,
                  payload_json = CASE WHEN sa.payload_json ? 'occurrences' THEN jsonb_set(sa.payload_json, '{occurrences}', (
                    SELECT COALESCE(jsonb_agg(x.elem ORDER BY x.ord), '[]'::jsonb) FROM (
                      SELECT DISTINCT ON (COALESCE(y.elem->>'sourceEventId', y.ord::text)) y.elem, y.ord FROM (
                        SELECT CASE WHEN o.elem->>'sourceEventId' = ANY($1::text[])
                                    THEN jsonb_set(o.elem, '{sourceEventId}', to_jsonb($2::text)) ELSE o.elem END AS elem, o.ord
                          FROM jsonb_array_elements(sa.payload_json->'occurrences') WITH ORDINALITY o(elem, ord)) y
                       ORDER BY COALESCE(y.elem->>'sourceEventId', y.ord::text), y.ord) x)) ELSE sa.payload_json END,
                  occurrence_count = GREATEST(1, sa.occurrence_count - (
                    SELECT count(*) - count(DISTINCT COALESCE(
                             CASE WHEN o.elem->>'sourceEventId' = ANY($1::text[]) THEN $2::text
                                  ELSE o.elem->>'sourceEventId' END, o.ord::text))
                      FROM jsonb_array_elements(COALESCE(sa.payload_json->'occurrences', '[]'::jsonb))
                           WITH ORDINALITY o(elem, ord)))::int
            WHERE sa.source_event_id = ANY($1::uuid[])
               OR EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(sa.payload_json->'occurrences', '[]'::jsonb)) oe
                           WHERE oe->>'sourceEventId' = ANY($1::text[]))`,
          [ids, keepId],
        );
        await m.query(`DELETE FROM iot_device_events WHERE id = ANY($1::uuid[])`, [ids]);
      });
      this.logger.warn(
        `HGVision đổi định danh object ${hgObjectId}: ${old.map((o) => o.sz ?? 'không rõ').join(', ')} → ${szUid ?? 'không rõ'}; đã gỡ ${ids.length} sự kiện cũ (user ${old.map((o) => o.uid ?? '-').join(', ')}).`,
      );
    } catch (e) {
      this.logger.warn(
        `Gỡ sự kiện đổi định danh (object ${hgObjectId}) lỗi: ${e instanceof Error ? e.message : 'unknown'}`,
      );
    }
  }

  /**
   * Lượt qua cổng từ nhận diện khuôn mặt: kênh phải gắn khu vực cổng (ivss.channel_zone_map) và có
   * hướng enter/leave (ivss.channel_direction_map, 'seen' bỏ qua). Một người đi qua sinh nhiều sự
   * kiện ⇒ bỏ qua nếu cùng người/cổng/hướng đã có lượt trong FACE_GATE_DEDUP_SECONDS.
   */
  private async writeFaceGateLog(
    channelId: number,
    userId: string,
    eventTime: Date,
    deviceId: string,
    sourceEventId: string | null,
  ): Promise<void> {
    if (!this.gateAccessLogService) return;
    const rows: Array<{ zone_id: string | null; direction: string | null }> =
      await this.dataSource.manager.query(
        `SELECT (SELECT config_json->>$1 FROM system_configs
                  WHERE config_key = 'ivss.channel_zone_map' AND is_active = true LIMIT 1) AS zone_id,
                (SELECT config_json->>$1 FROM system_configs
                  WHERE config_key = 'ivss.channel_direction_map' AND is_active = true LIMIT 1) AS direction`,
        [String(channelId)],
      );
    const zoneId = rows[0]?.zone_id;
    const dir = rows[0]?.direction;
    if (!zoneId || !/^[0-9a-f-]{36}$/i.test(zoneId) || (dir !== 'enter' && dir !== 'leave')) return;
    const dup: unknown[] = await this.dataSource.manager.query(
      `SELECT 1 FROM gate_access_logs
        WHERE user_id = $1 AND zone_id = $2 AND direction = $3
          AND access_time BETWEEN $4::timestamptz - make_interval(secs => $5)
                              AND $4::timestamptz + make_interval(secs => $5)
        LIMIT 1`,
      [userId, zoneId, dir, eventTime, FACE_GATE_DEDUP_SECONDS],
    );
    if (dup.length) return;
    const res = await this.gateAccessLogService.writeGateLog({
      zoneId,
      direction: dir,
      accessTime: eventTime,
      deviceId,
      eventId: sourceEventId,
      userId,
      metadata: { source: 'face', channelId },
    });
    if (res.written && dir === 'leave' && this.gateLogPairingService) {
      await this.gateLogPairingService.pairForLeaveLog(res.logId).catch(() => undefined);
    }
  }

  private async resolveRoom(channelId: number): Promise<string | null> {
    const map = await this.getChannelRoomMap();
    return map[String(channelId)] ?? null;
  }

  /** OQ-2: system_configs[ivss.channel_room_map] config_json {channelId: room_uuid}; validate uuid (SEC-03). */
  private async getChannelRoomMap(): Promise<Record<string, string>> {
    const rows: ConfigRow[] = await this.dataSource.manager.query(
      `SELECT config_json FROM system_configs
       WHERE config_key = 'ivss.channel_room_map' AND is_active = true LIMIT 1`,
    );
    const raw = rows[0]?.config_json;
    const out: Record<string, string> = {};
    if (raw && typeof raw === 'object') {
      for (const [k, v] of Object.entries(raw)) {
        if (typeof v === 'string' && UUID_RE.test(v)) out[k] = v;
      }
    }
    return out;
  }

  /**
   * ZPW-001 (UC-109, QĐ-2): system_configs[ivss.channel_presence_zone_map] {channelId: zone_uuid};
   * validate uuid. KEY RIÊNG với channel_room_map/channel_zone_map (camera một-vai-một-channel).
   * Không cache. Đọc lỗi → {} (KHÔNG throw): channel không map → zone_unmapped (AC-BACKCOMPAT).
   *
   * ⚠ NỢ TD-ZPW-1: bản đọc thứ 4 cùng khuôn `system_configs` channel-map. Sửa validate ở đây
   * phải soát cả: ivss-occupancy-ingest.service.ts:119, ivss-presence-ingestion.service.ts:289,
   * anpr/vehicle-resolve.service.ts:265. Gom thành util sau khi scope ổn định (plan §11).
   */
  private async getChannelPresenceZoneMap(): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    try {
      const rows: ConfigRow[] = await this.dataSource.manager.query(
        `SELECT config_json FROM system_configs
         WHERE config_key = $1 AND is_active = true LIMIT 1`,
        [IVSS_CHANNEL_PRESENCE_ZONE_MAP_KEY],
      );
      const raw = rows[0]?.config_json;
      if (raw && typeof raw === 'object') {
        for (const [k, v] of Object.entries(raw)) {
          if (typeof v === 'string' && UUID_RE.test(v)) out[k] = v;
        }
      }
    } catch (e) {
      this.logger.warn(
        `IVSS channel_presence_zone_map read failed (→ zone_unmapped): ${
          e instanceof Error ? e.message : 'unknown'
        }`,
      );
    }
    return out;
  }

  /**
   * Task B: system_configs[ivss.channel_direction_map] config_json {channelId: enter|leave|seen}.
   * MIRROR getChannelRoomMap (cùng query, is_active=true). Chỉ nhận value ∈ {enter,leave,seen}
   * (value lạ → bỏ entry). Lookup dùng String(channelId) — nhất quán channel_room_map.
   * Đọc config lỗi → trả rỗng (KHÔNG throw): map-miss = đường cũ (eventAction/'seen').
   */
  // ⚠ NỢ A.6: bản đọc THỨ HAI cùng config ở vehicle-resolve.service.ts (getChannelDirectionMap, luồng xe) — sửa validate ở đây phải sửa cả bên đó.
  private async getChannelDirectionMap(): Promise<Record<string, Direction>> {
    const out: Record<string, Direction> = {};
    try {
      const rows: ConfigRow[] = await this.dataSource.manager.query(
        `SELECT config_json FROM system_configs
         WHERE config_key = 'ivss.channel_direction_map' AND is_active = true LIMIT 1`,
      );
      const raw = rows[0]?.config_json;
      if (raw && typeof raw === 'object') {
        for (const [k, v] of Object.entries(raw)) {
          if (v === 'enter' || v === 'leave' || v === 'seen') out[k] = v;
        }
      }
    } catch (e) {
      this.logger.warn(
        `IVSS channel_direction_map read failed (fallback eventAction): ${
          e instanceof Error ? e.message : 'unknown'
        }`,
      );
    }
    return out;
  }

  /**
   * Tìm cuộc họp đang diễn ra tại phòng, ở đúng thời điểm quẹt mặt.
   *
   * [F-B] Nhận CẢ `scheduled` lẫn `in_progress`, KHÔNG chỉ `in_progress` như
   * trước. Cửa sổ thời gian (`BETWEEN start_time AND end_time`) mới là điều
   * kiện quyết định "họp có đang diễn ra không" — `status` chỉ phản ánh đã có
   * ai bấm "bắt đầu" chưa.
   *
   * Vì sao cần: cron `meeting-status-advance` (F-A) lật `scheduled` →
   * `in_progress` mỗi phút, nên vẫn còn khe tối đa ~1 phút ngay đầu giờ mà
   * họp còn `scheduled`. Trước fix, mọi lần quẹt mặt rơi vào khe đó bị tính
   * `unmatched` vĩnh viễn (raw event đã ghi, không quay lại sửa). Nới điều
   * kiện ở đây bịt khe đó, đồng thời giữ hệ thống chạy đúng cả khi cron bị
   * tắt (`SCHEDULER_MEETING_STATUS_ENABLED=false`) — điểm danh không phụ
   * thuộc vào việc cron có được bật hay không.
   *
   * VẪN loại `cancelled` (họp đã hủy không điểm danh), `completed` (đã kết
   * thúc), `draft`/`pending_approval` (chưa được duyệt, chưa giữ phòng thật).
   */
  /**
   * Ghi nhận điểm danh cuộc họp vào `attendance_records` + `attendance_events` khi camera
   * nhận diện khớp người thuộc cuộc họp (mirror FaceAttendanceService).
   * - Lần đầu trong cuộc họp → INSERT `present` (vào sớm / trong grace) hoặc `late` (sau grace).
   * - Các lần sau → chỉ cập nhật `last_detected_at`.
   * - Best-effort (try/catch): không bao giờ ném lỗi làm hỏng luồng ingest chính.
   */
  private async recordMeetingAttendance(input: {
    meetingId: string;
    roomId: string;
    userId: string;
    deviceId: string;
    eventTime: Date;
  }): Promise<void> {
    try {
      const meetings: Array<{
        id: string;
        start_time?: Date | string;
        end_time?: Date | string;
        actual_end_time?: Date | string | null;
        status?: string;
        attendance_enabled?: boolean;
      }> = await this.dataSource.manager.query(
        `SELECT id, start_time, end_time, actual_end_time, status, attendance_enabled
           FROM meetings
          WHERE id = $1 AND deleted_at IS NULL
          LIMIT 1`,
        [input.meetingId],
      );
      const meeting = meetings?.[0];
      if (
        !meeting ||
        !meeting.start_time ||
        !meeting.end_time ||
        meeting.attendance_enabled === false ||
        meeting.status === 'completed' ||
        meeting.status === 'cancelled'
      ) {
        return;
      }

      const effectiveEnd = new Date(meeting.actual_end_time ?? meeting.end_time);
      if (input.eventTime.getTime() > effectiveEnd.getTime()) return;

      const grace = await getAttendanceLateGraceMinutes(
        this.dataSource.manager,
        this.configService,
      );
      const start = new Date(meeting.start_time);
      const isLate = input.eventTime.getTime() > start.getTime() + grace * 60_000;
      const lateMinutes = isLate
        ? Math.max(
            0,
            Math.round((input.eventTime.getTime() - start.getTime()) / 60_000),
          )
        : 0;

      const existing: Array<{ id: string }> =
        await this.dataSource.manager.query(
          `SELECT id FROM attendance_records WHERE meeting_id = $1 AND user_id = $2 AND ${CAMERA_RECORD_FILTER} LIMIT 1`,
          [input.meetingId, input.userId],
        );

      let recordId: string;
      let eventType: 'check_in' | 'face_detected';
      if (existing?.[0]?.id) {
        recordId = existing[0].id;
        eventType = 'face_detected';
        await this.dataSource.manager.query(
          `UPDATE attendance_records
              SET last_detected_at = GREATEST(COALESCE(last_detected_at, $2), $2),
                  updated_at = now()
            WHERE id = $1`,
          [recordId, input.eventTime],
        );
      } else {
        const insertedId = await insertAttendanceOnce(this.dataSource, {
          meetingId: input.meetingId,
          userId: input.userId,
          method: 'door_camera',
          at: input.eventTime,
          isLate,
          lateMinutes,
        });
        if (!insertedId) return; // luồng khác vừa ghi người này
        recordId = insertedId;
        eventType = 'check_in';
      }

      await this.dataSource.manager.query(
        `INSERT INTO attendance_events
           (meeting_id, attendance_record_id, user_id, room_id, device_id,
            event_type, event_time, source_type)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'camera')`,
        [
          input.meetingId,
          recordId,
          input.userId,
          input.roomId,
          input.deviceId,
          eventType,
          input.eventTime,
        ],
      );

      if (eventType === 'check_in') {
        try {
          this.websocketService.emitToRoom(
            `meeting:${input.meetingId}`,
            'meeting.attendance.updated',
            {
              meetingId: input.meetingId,
              userId: input.userId,
              attendanceStatus: isLate ? 'late' : 'present',
              checkInTime: input.eventTime.toISOString(),
            },
          );
        } catch (wsErr) {
          this.logger.warn(
            `WS emit meeting.attendance.updated failed: ${
              wsErr instanceof Error ? wsErr.message : 'unknown'
            }`,
          );
        }
      }
    } catch (e) {
      this.logger.warn(
        `Ghi điểm danh cuộc họp từ camera lỗi (meeting=${input.meetingId} user=${input.userId}): ${
          e instanceof Error ? e.message : 'unknown'
        }`,
      );
    }
  }

  /** Đọc số phút cho phép điểm danh vào sớm trước giờ bắt đầu (mặc định 15 phút). */
  private async getEarlyCheckinMinutes(): Promise<number> {
    try {
      const rows: Array<{ config_value: string | null }> =
        await this.dataSource.manager.query(
          `SELECT config_value FROM system_configs
           WHERE config_key = 'attendance.early_checkin_minutes' AND is_active = true LIMIT 1`,
        );
      const parsed = Number(rows[0]?.config_value);
      if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 120) {
        return Math.floor(parsed);
      }
    } catch {
      // fallback mặc định
    }
    return 15;
  }

  private async resolveServedRoomMeeting(
    primaryRoomId: string,
    eventTime: Date,
    userId: string | null,
    allowHistorical = false,
  ): Promise<{ roomId: string; meetingId: string; isParticipant: boolean } | null> {
    try {
      const devRows: Array<{ served_room_ids: unknown }> =
        await this.dataSource.manager.query(
          `SELECT metadata_json->'served_room_ids' AS served_room_ids
             FROM iot_devices
            WHERE room_id = $1
              AND jsonb_typeof(metadata_json->'served_room_ids') = 'array'`,
          [primaryRoomId],
        );
      const extraRoomIds = [
        ...new Set(
          devRows.flatMap((r) =>
            Array.isArray(r.served_room_ids)
              ? r.served_room_ids.filter(
                  (id): id is string =>
                    typeof id === 'string' &&
                    UUID_RE.test(id) &&
                    id !== primaryRoomId,
                )
              : [],
          ),
        ),
      ];
      if (extraRoomIds.length === 0) return null;

      let fallback: { roomId: string; meetingId: string; isParticipant: boolean } | null = null;
      for (const extraRoomId of extraRoomIds) {
        const mId = await this.resolveMeeting(extraRoomId, eventTime, userId, allowHistorical);
        if (!mId) continue;
        let isPart = false;
        if (userId) {
          const pr: IdRow[] = await this.dataSource.manager.query(
            `SELECT id FROM meeting_participants
             WHERE meeting_id = $1 AND user_id = $2 LIMIT 1`,
            [mId, userId],
          );
          isPart = !!pr[0];
        }
        if (isPart) {
          return { roomId: extraRoomId, meetingId: mId, isParticipant: true };
        }
        if (!fallback) {
          fallback = { roomId: extraRoomId, meetingId: mId, isParticipant: false };
        }
      }
      return fallback;
    } catch {
      return null;
    }
  }

  /**
   * Cuộc họp của phòng tại thời điểm camera thấy. Hai cuộc họp sát nhau thì cùng nằm trong khung
   * giờ (cuộc sau được đến sớm): lấy cuộc họp có mời người này trước, rồi mới tới cuộc đang diễn ra.
   */
  private async resolveMeeting(
    roomId: string,
    eventTime: Date,
    userId: string | null,
    allowHistorical = false,
  ): Promise<string | null> {
    const earlyMin = await this.getEarlyCheckinMinutes();
    const allowedStatuses = allowHistorical
      ? ['scheduled', 'in_progress', 'completed']
      : ['scheduled', 'in_progress'];
    const rows: IdRow[] = await this.dataSource.manager.query(
      `SELECT m.id FROM meetings m
         LEFT JOIN meeting_participants mp
                ON mp.meeting_id = m.id AND mp.user_id = $5::uuid
       WHERE m.room_id = $1 AND m.status = ANY($4::text[])
         AND $2 BETWEEN (m.start_time - ($3 * interval '1 minute')) AND m.end_time
         AND m.deleted_at IS NULL
       ORDER BY
         (mp.user_id IS NOT NULL) DESC,
         CASE WHEN $2 >= m.start_time THEN 0 ELSE 1 END ASC,
         m.start_time ASC
       LIMIT 1`,
      [roomId, eventTime, earlyMin, allowedStatuses, userId],
    );
    return rows[0]?.id ?? null;
  }
}
