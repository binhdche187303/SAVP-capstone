import { MigrationInterface, QueryRunner } from 'typeorm';

// Authoritative A1 code-to-symbol assignment: annotated images supplied by user
// on 14/12/2026. These supersede the earlier interpretation of Excel drawing numbers.
// T1-2 has no label in the supplied image (reported faulty); its point is the
// remaining AI symbol beside T1-3, inferred by elimination and needs confirmation.
// Keep physical device identity, IP, room/zone links and angle unchanged.
export const A1_CONFIRMED_CODE_POINTS = [
  { code: 'G-1', floor: 'A1 - Tầng G', before: [89, 167], after: [907, 167] },
  { code: 'G-2', floor: 'A1 - Tầng G', before: [131, 182], after: [865, 173] },
  { code: 'G-3', floor: 'A1 - Tầng G', before: [131, 173], after: [865, 182] },
  { code: 'G-4', floor: 'A1 - Tầng G', before: [403, 189], after: [594, 191] },
  { code: 'G-6', floor: 'A1 - Tầng G', before: [594, 191], after: [89, 167] },
  { code: 'G-7', floor: 'A1 - Tầng G', before: [865, 182], after: [131, 173] },
  { code: 'G-8', floor: 'A1 - Tầng G', before: [865, 173], after: [131, 182] },
  { code: 'G-9', floor: 'A1 - Tầng G', before: [907, 167], after: [403, 189] },
  { code: 'T1-1', floor: 'A1 - Tầng 1', before: [135, 127], after: [862, 127] },
  { code: 'T1-2', floor: 'A1 - Tầng 1', before: [426, 148], after: [572, 148] },
  { code: 'T1-3', floor: 'A1 - Tầng 1', before: [440, 157], after: [558, 157] },
  { code: 'T1-4', floor: 'A1 - Tầng 1', before: [862, 127], after: [135, 127] },
  { code: 'T1-5', floor: 'A1 - Tầng 1', before: [572, 148], after: [426, 148] },
  { code: 'T1-6', floor: 'A1 - Tầng 1', before: [558, 157], after: [440, 157] },
];

export class MatchA1CameraCodesToAnnotatedPlan20261214000002 implements MigrationInterface {
  name = 'MatchA1CameraCodesToAnnotatedPlan20261214000002';

  private async update(
    queryRunner: QueryRunner,
    reverse: boolean,
  ): Promise<void> {
    for (const point of A1_CONFIRMED_CODE_POINTS) {
      const from = reverse ? point.after : point.before;
      const to = reverse ? point.before : point.after;
      await queryRunner.query(
        `UPDATE iot_devices SET metadata_json = jsonb_set(
           jsonb_set(metadata_json, '{layout,x}', to_jsonb($4::int)),
           '{layout,y}', to_jsonb($5::int))
         WHERE device_code = $1 AND metadata_json->'layout'->>'floor_key' = $2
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
