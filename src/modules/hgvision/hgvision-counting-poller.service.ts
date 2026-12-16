import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { HgvisionClient } from './hgvision.client.js';
import type { HgvisionCountingLine } from './hgvision.client.js';
import { HGVISION_CLIENT } from './hgvision.constants.js';
import { parseCameraChannelMap } from './hgvision-event.mapper.js';
import { ZonePresenceWriterService } from '../zones/services/zone-presence-writer.service.js';

interface ConfigRow {
  config_key: string;
  config_json: unknown;
}

interface DeviceZoneRow {
  id: string;
  zone_id: string | null;
  device_code: string | null;
  device_name: string | null;
  camera_name: string | null;
}

interface ResolvedCameraTarget {
  zoneId: string;
  deviceId: string | null;
}

interface ZoneBucketAcc {
  zoneId: string;
  deviceId: string | null;
  inCount: number;
  outCount: number;
  lineIds: string[];
  cameraNames: Set<string>;
  fromSec: number;
}

const DEFAULT_POLL_INTERVAL_MS = 60_000;
const MIN_POLL_INTERVAL_MS = 10_000;
const INITIAL_DELAY_MS = 5_000;
/** Lấy bù tối đa 1 giờ cho vạch bị lỗi liên tiếp (tránh 1 cửa sổ quá dài sau sự cố kéo dài). */
const MAX_CATCHUP_SEC = 3_600;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseStringMap(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'string' && v.trim()) out[k.trim()] = v.trim();
  }
  return out;
}

/**
 * HgvisionCountingPollerService — lấy định kỳ số liệu đếm lưu lượng (vạch đếm) từ
 * HGVision (`GET /api/counting-lines` + `/counts`) và ghi `event_type='count'` vào
 * `zone_presence_events` qua `ZonePresenceWriterService` để trang `/zone-traffic`
 * (biểu đồ lưu lượng & heatmap khu vực) có dữ liệu thật.
 *
 * Chỉ chạy khi `CAMERA_PROVIDER=hgvision`.
 */
@Injectable()
export class HgvisionCountingPollerService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(HgvisionCountingPollerService.name);
  private initialTimer: NodeJS.Timeout | null = null;
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private lastWindowEndSec = 0;
  /**
   * Mốc cuối đã ghi xong của từng vạch. Chỉ tiến khi đọc counts + ghi DB thành công, để lượt
   * sau lấy bù cửa sổ bị lỗi (HGVision timeout/5xx) thay vì mất hẳn lưu lượng của khoảng đó.
   */
  private readonly lineWindowEndSec = new Map<string, number>();
  /** Ghi nhớ lượt trước của từng (zone, device) để bỏ qua các tick 0 liên tiếp. */
  private readonly lastCountByKey = new Map<string, number>();

  constructor(
    @Inject(HGVISION_CLIENT) private readonly client: HgvisionClient,
    private readonly config: ConfigService,
    private readonly dataSource: DataSource,
    private readonly zonePresenceWriter: ZonePresenceWriterService,
  ) {}

  onModuleInit(): void {
    const provider = this.config
      .get<string>('CAMERA_PROVIDER', 'ivss')
      .toLowerCase();
    if (provider !== 'hgvision') return;

    const intervalMs = Math.max(
      MIN_POLL_INTERVAL_MS,
      Number(
        this.config.get<number>(
          'HGVISION_COUNTING_POLL_INTERVAL_MS',
          DEFAULT_POLL_INTERVAL_MS,
        ),
      ) || DEFAULT_POLL_INTERVAL_MS,
    );
    const intervalSec = Math.round(intervalMs / 1000);
    this.lastWindowEndSec = Math.floor(Date.now() / 1000) - intervalSec;

    this.logger.log(
      `HGVision counting poller bật: mỗi ${intervalMs}ms (counting:read → zone_presence_events)`,
    );
    this.initialTimer = setTimeout(() => void this.tick(), INITIAL_DELAY_MS);
    this.initialTimer.unref?.();
    this.timer = setInterval(() => void this.tick(), intervalMs);
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.initialTimer) {
      clearTimeout(this.initialTimer);
      this.initialTimer = null;
    }
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async tick(nowMs = Date.now()): Promise<{ written: number; lines: number }> {
    if (this.running) return { written: 0, lines: 0 };
    this.running = true;
    try {
      const nowSec = Math.floor(nowMs / 1000);
      const fromSec =
        this.lastWindowEndSec > 0 && this.lastWindowEndSec < nowSec
          ? this.lastWindowEndSec
          : nowSec - 60;

      const lines = await this.client.listCountingLines();
      if (!Array.isArray(lines) || lines.length === 0) {
        this.lastWindowEndSec = nowSec;
        this.lineWindowEndSec.clear();
        return { written: 0, lines: 0 };
      }
      const lineFromSec = (lineId: string): number => {
        const last = this.lineWindowEndSec.get(lineId);
        if (last === undefined || last >= nowSec) return fromSec;
        return Math.max(last, nowSec - MAX_CATCHUP_SEC);
      };
      const advance = (lineIds: string[]) => {
        for (const id of lineIds) this.lineWindowEndSec.set(id, nowSec);
      };

      const targetResolver = await this.buildCameraTargetResolver();
      const buckets = new Map<string, ZoneBucketAcc>();

      for (const line of lines) {
        if (!line?.line_id || !line?.camera_name) continue;
        const target = targetResolver(line.camera_name);
        if (!target) {
          advance([line.line_id]);
          continue;
        }

        const lineFrom = lineFromSec(line.line_id);
        const counts = await this.fetchLineCounts(line, lineFrom, nowSec);
        if (!counts) continue; // giữ mốc cũ ⇒ lượt sau lấy bù

        const key = `${target.zoneId}::${target.deviceId ?? ''}`;
        let acc = buckets.get(key);
        if (!acc) {
          acc = {
            zoneId: target.zoneId,
            deviceId: target.deviceId,
            inCount: 0,
            outCount: 0,
            lineIds: [],
            cameraNames: new Set<string>(),
            fromSec: lineFrom,
          };
          buckets.set(key, acc);
        }
        acc.inCount += counts.inCount;
        acc.outCount += counts.outCount;
        acc.lineIds.push(line.line_id);
        acc.cameraNames.add(line.camera_name);
        acc.fromSec = Math.min(acc.fromSec, lineFrom);
      }

      const eventTime = new Date(nowSec * 1000);
      let written = 0;

      for (const [key, acc] of buckets) {
        const total = Math.max(0, acc.inCount + acc.outCount);
        const prev = this.lastCountByKey.get(key) ?? 0;
        // Bỏ qua các tick 0 liên tiếp để không làm phình bảng; vẫn ghi khi rơi từ >0 về 0.
        if (total === 0 && prev === 0) {
          advance(acc.lineIds);
          continue;
        }

        try {
          await this.zonePresenceWriter.writeCountEvent({
            zoneId: acc.zoneId,
            occupancyCount: total,
            eventTime,
            deviceId: acc.deviceId,
            metadata: {
              source: 'hgvision_counting',
              cameraNames: [...acc.cameraNames],
              lineIds: acc.lineIds,
              inCount: acc.inCount,
              outCount: acc.outCount,
              windowSec: Math.max(1, nowSec - acc.fromSec),
            },
          });
          this.lastCountByKey.set(key, total);
          advance(acc.lineIds);
          written++;
        } catch (e) {
          this.logger.warn(
            `Ghi count lưu lượng zone=${acc.zoneId} lỗi: ${e instanceof Error ? e.message : 'unknown'}`,
          );
        }
      }

      // Bỏ mốc của vạch đã bị xóa trên HGVision.
      const liveIds = new Set(lines.map((l) => l?.line_id).filter(Boolean));
      for (const id of [...this.lineWindowEndSec.keys()]) {
        if (!liveIds.has(id)) this.lineWindowEndSec.delete(id);
      }
      this.lastWindowEndSec = nowSec;
      return { written, lines: lines.length };
    } catch (e) {
      this.logger.warn(
        `HGVision counting poll lỗi: ${e instanceof Error ? e.message : 'unknown'}`,
      );
      return { written: 0, lines: 0 };
    } finally {
      this.running = false;
    }
  }

  private async fetchLineCounts(
    line: HgvisionCountingLine,
    fromSec: number,
    nowSec: number,
  ): Promise<{ inCount: number; outCount: number } | null> {
    try {
      const res = await this.client.getCountingCounts(
        line.line_id,
        fromSec,
        nowSec,
      );
      const inCount = Math.max(0, Number(res?.in_count ?? 0) || 0);
      const outCount = Math.max(0, Number(res?.out_count ?? 0) || 0);
      return { inCount, outCount };
    } catch (e) {
      this.logger.debug(
        `Đọc counts vạch ${line.line_id} (${line.camera_name}) lỗi: ${e instanceof Error ? e.message : 'unknown'}`,
      );
      return null;
    }
  }

  /**
   * Ánh xạ `camera_name` → `{ zoneId, deviceId }`:
   * 1. Ưu tiên `iot_devices` (khớp metadata_json->>'camera_name', device_code, device_name).
   * 2. Fallback `system_configs`: `hgvision.camera_channel_map` → `ivss.channel_presence_zone_map`
   *    (hoặc `ivss.channel_zone_map`).
   */
  private async buildCameraTargetResolver(): Promise<
    (cameraName: string) => ResolvedCameraTarget | null
  > {
    const [devices, configs] = await Promise.all([
      this.dataSource
        .query<DeviceZoneRow[]>(
          `SELECT id, zone_id, device_code, device_name,
                  metadata_json->>'camera_name' AS camera_name
             FROM iot_devices`,
        )
        .catch(() => [] as DeviceZoneRow[]),
      this.dataSource
        .query<ConfigRow[]>(
          `SELECT config_key, config_json
             FROM system_configs
            WHERE config_key IN (
              'hgvision.camera_channel_map',
              'ivss.channel_presence_zone_map',
              'ivss.channel_zone_map'
            )
              AND is_active = true`,
        )
        .catch(() => [] as ConfigRow[]),
    ]);

    const deviceByKey = new Map<
      string,
      { id: string; zoneId: string | null }
    >();
    for (const d of devices) {
      const entry = {
        id: d.id,
        zoneId: d.zone_id && UUID_RE.test(d.zone_id) ? d.zone_id : null,
      };
      for (const candidate of [d.camera_name, d.device_code, d.device_name]) {
        const key = candidate?.trim().toLowerCase();
        if (key && !deviceByKey.has(key)) deviceByKey.set(key, entry);
      }
    }

    const cfgMap = new Map(configs.map((c) => [c.config_key, c.config_json]));
    const camChannelMap = parseCameraChannelMap(
      cfgMap.get('hgvision.camera_channel_map'),
    );
    const presenceZoneMap = parseStringMap(
      cfgMap.get('ivss.channel_presence_zone_map'),
    );
    const gateZoneMap = parseStringMap(cfgMap.get('ivss.channel_zone_map'));

    return (cameraName: string): ResolvedCameraTarget | null => {
      const norm = cameraName.trim().toLowerCase();
      const dev = deviceByKey.get(norm);
      if (dev?.zoneId) {
        return { zoneId: dev.zoneId, deviceId: dev.id };
      }

      const channelId =
        camChannelMap[cameraName] ??
        camChannelMap[cameraName.trim()] ??
        Object.entries(camChannelMap).find(
          ([k]) => k.trim().toLowerCase() === norm,
        )?.[1];
      if (channelId !== undefined) {
        const mappedZone =
          presenceZoneMap[String(channelId)] ?? gateZoneMap[String(channelId)];
        if (mappedZone && UUID_RE.test(mappedZone)) {
          return { zoneId: mappedZone, deviceId: dev?.id ?? null };
        }
      }

      return null;
    };
  }
}
