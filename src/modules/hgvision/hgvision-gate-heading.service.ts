import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import { VEHICLE_EVENT_HANDLER } from '../../common/ports/vehicle-event-hook.js';
import type { VehicleEventHandlerPort } from '../../common/ports/vehicle-event-hook.js';
import { headingFromTrajectory } from '../anpr/utils/vehicle-heading.js';
import { HgvisionClient } from './hgvision.client.js';
import { HGVISION_CLIENT } from './hgvision.constants.js';

const MAX_TRIES = 3;
const BATCH = 40;

/**
 * Ô tô vừa được đọc biển khi mới vào khung hình thì quỹ đạo còn ngắn, chưa biết lại gần hay đi
 * xa. Đợi xe đi hết khung hình rồi đọc lại, tối đa MAX_TRIES lần; vẫn không rõ thì để nguyên
 * 'unknown', không đoán.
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
      const rows: Array<{ id: string; object_id: string; channel: string }> =
        await this.dataSource.manager.query(
          `SELECT id, payload_json->>'hgObjectId' AS object_id, payload_json->>'channelId' AS channel
             FROM iot_device_events
            WHERE event_type = 'ivss_vehicle_event'
              AND event_time BETWEEN now() - interval '2 hours' AND now() - interval '45 seconds'
              AND payload_json->>'heading' = 'unknown'
              AND payload_json->>'hgObjectId' <> ''
              AND COALESCE((payload_json->>'headingTries')::int, 0) < ${MAX_TRIES}
            ORDER BY event_time
            LIMIT ${BATCH}`,
        );
      for (const r of rows) {
        const heading = await this.client
          .getObjectTrajectory(r.object_id)
          .then((t) => headingFromTrajectory(t?.points))
          .catch(() => null);
        if (heading) {
          await this.vehicleHandler.applyHeading?.(
            r.id,
            Number(r.channel),
            heading,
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
