import { MigrationInterface, QueryRunner } from 'typeorm';

// CameraAI.xlsx, sheet "IP camera" and its embedded numbered A1 drawings.
// "Phải/Trái" follows the drawing, not the observer's guess of corridor order.
export const A1_NUMBERED_POINTS = [
  {
    code: 'G-2',
    floor: 'A1 - Tầng G',
    drawing: '2 - Phải',
    before: [131, 173],
    after: [131, 182],
  },
  {
    code: 'G-3',
    floor: 'A1 - Tầng G',
    drawing: '3 - Phải',
    before: [131, 182],
    after: [131, 173],
  },
  {
    code: 'G-4',
    floor: 'A1 - Tầng G',
    drawing: '6 - Phải',
    before: [498, 141],
    after: [403, 189],
  },
  {
    code: 'G-5',
    floor: 'A1 - Tầng G',
    drawing: '8 - Phải',
    before: [403, 189],
    after: [498, 141],
  },
  {
    code: 'T1-4',
    floor: 'A1 - Tầng 1',
    drawing: '1 - Trái',
    before: [558, 157],
    after: [862, 127],
  },
  {
    code: 'T1-6',
    floor: 'A1 - Tầng 1',
    drawing: '4 - Trái',
    before: [862, 127],
    after: [558, 157],
  },
];

export class MatchA1CameraPointsToNumberedDrawing20261213000002 implements MigrationInterface {
  name = 'MatchA1CameraPointsToNumberedDrawing20261213000002';

  private async update(
    queryRunner: QueryRunner,
    reverse: boolean,
  ): Promise<void> {
    for (const point of A1_NUMBERED_POINTS) {
      const from = reverse ? point.after : point.before;
      const to = reverse ? point.before : point.after;
      await queryRunner.query(
        `UPDATE iot_devices SET metadata_json = jsonb_set(
           jsonb_set(metadata_json, '{layout,x}', to_jsonb($4::int)),
           '{layout,y}', to_jsonb($5::int))
         WHERE device_code = $1 AND metadata_json->'layout'->>'floor_key' = $2
           AND metadata_json->>'drawing_no' = $7
           AND metadata_json->'layout'->>'x' = $3
           AND metadata_json->'layout'->>'y' = $6
           AND NOT EXISTS (
             SELECT 1 FROM system_configs
             WHERE config_key = 'camera_layout.floor_plans' AND config_json ? $2
           )`,
        [
          point.code,
          point.floor,
          String(from[0]),
          to[0],
          to[1],
          String(from[1]),
          point.drawing,
        ],
      );
    }
  }

  async up(queryRunner: QueryRunner): Promise<void> {
    await this.update(queryRunner, false);
  }
  async down(queryRunner: QueryRunner): Promise<void> {
    await this.update(queryRunner, true);
  }
}
