import { MigrationInterface, QueryRunner } from 'typeorm';

// Match only the red Camera AI symbols, not the blue security-camera symbols.
// Numbered points: CameraAI.xlsx. Coordinates: default FE floor-plan images,
// using a 1000-unit width and proportional height. Preserve existing angles.
export const A2_B1_AI_POINTS = [
  { code: 'HT-1', floor: 'A2 - Tầng 1', drawing: '3', before: [593, 285], after: [621, 316] },
  { code: 'HT-2', floor: 'A2 - Tầng 1', drawing: '4', before: [593, 368], after: [621, 217] },
  { code: 'B1-1', floor: 'B1 - Tầng G', drawing: '1', before: [220, 246], after: [224, 113] },
  { code: 'B1-2', floor: 'B1 - Tầng G', drawing: '4', before: [922, 248], after: [926, 116] },
];

export class MatchA2B1CameraAiDrawingPoints20261214000001 implements MigrationInterface {
  name = 'MatchA2B1CameraAiDrawingPoints20261214000001';

  private async update(
    queryRunner: QueryRunner,
    reverse: boolean,
  ): Promise<void> {
    for (const point of A2_B1_AI_POINTS) {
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
