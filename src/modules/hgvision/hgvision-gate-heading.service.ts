import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import { VEHICLE_EVENT_HANDLER } from '../../common/ports/vehicle-event-hook.js';
import type { VehicleEventHandlerPort } from '../../common/ports/vehicle-event-hook.js';
import {
  headingFromTrajectory,
  USUAL_CAR_CAMERAS,
  usualCarHeading,
} from '../anpr/utils/vehicle-heading.js';
import { HgvisionClient } from './hgvision.client.js';
import { HGVISION_CLIENT } from './hgvision.constants.js';

const MAX_TRIES = 3;
const BATCH = 40;

/**
 * Ô tô vừa được đọc biển khi mới vào khung hình thì quỹ đạo còn ngắn, chưa biết lại gần hay đi
 * xa. Đợi xe đi hết khung hình rồi đọc lại, tối đa MAX_TRIES lần; vẫn không rõ thì để nguyên
 * 'unknown', trừ làn mà ô tô gần như chỉ đi một chiều (usualCarHeading).
 */
@Injectable()
export class HgvisionGateHeadingService {
  private readonly logger = new Logger(HgvisionGateHeadingService.name);
  private running = false;

  constructor(
    @Inject(HGVISION_CLIENT) private readonly client: HgvisionClient,
    @Inject(VEHICLE_EVENT_HANDLER)
    private readonly vehicleHandler: VehicleEventHandlerPort,
    private readonly dataSource: DataSource,
    private readonly config: ConfigService,
  ) {}

  @Cron(CronExpression.EVERY_MINUTE, { name: 'hgvision-gate-heading' })
  async retry(): Promise<void> {
    if (
      this.running ||
      this.config.get<string>('CAMERA_PROVIDER', 'ivss') !== 'hgvision'
    ) {
      return;
    }
    this.running = true;
    try {
      const rows: Array<{
        id: string;
        object_id: string;
        channel: string;
        camera: string | null;
        tries: number;
      }> = await this.dataSource.manager.query(
        `SELECT * FROM (
           SELECT id, event_time, payload_json->>'hgObjectId' AS object_id, payload_json->>'channelId' AS channel,
                  COALESCE((payload_json->>'headingTries')::int, 0) AS tries,
                  (SELECT c.key FROM system_configs s, jsonb_each_text(s.config_json) c
                    WHERE s.config_key = 'hgvision.camera_channel_map' AND s.is_active
                      AND c.value = payload_json->>'channelId' LIMIT 1) AS camera
             FROM iot_device_events
            WHERE event_type = 'ivss_vehicle_event'
              AND event_time BETWEEN now() - interval '1 day' AND now() - interval '45 seconds'
              AND payload_json->>'heading' = 'unknown'
              AND payload_json->>'hgObjectId' <> '') e
          WHERE (tries < ${MAX_TRIES} AND event_time > now() - interval '2 hours')
             OR lower(trim(camera)) = ANY($1::text[])
          ORDER BY event_time
          LIMIT ${BATCH}`,
        [USUAL_CAR_CAMERAS],
      );
      for (const r of rows) {
        const heading =
          r.tries < MAX_TRIES
            ? await this.client
                .getObjectTrajectory(r.object_id)
                .then((t) => headingFromTrajectory(t?.points))
                .catch(() => null)
            : null;
        if (heading) {
          await this.vehicleHandler.applyHeading?.(
            r.id,
            Number(r.channel),
            heading,
          );
          continue;
        }
        const usual = usualCarHeading(r.camera);
        if (usual && r.tries + 1 >= MAX_TRIES) {
          await this.vehicleHandler.applyHeading?.(
            r.id,
            Number(r.channel),
            usual,
            true,
          );
          continue;
        }
        await this.dataSource.manager.query(
          `UPDATE iot_device_events
              SET payload_json = payload_json || jsonb_build_object(
                    'headingTries', COALESCE((payload_json->>'headingTries')::int, 0) + 1)
            WHERE id = $1`,
          [r.id],
        );
      }
    } catch (e) {
      this.logger.warn(
        `Đọc lại hướng xe lỗi: ${e instanceof Error ? e.message : 'unknown'}`,
      );
    } finally {
      this.running = false;
    }
  }
}
