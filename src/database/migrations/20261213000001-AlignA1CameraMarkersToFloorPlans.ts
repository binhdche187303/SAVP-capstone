import { MigrationInterface, QueryRunner } from 'typeorm';

// Coordinates on a 1000-unit-wide canvas, scaled from the camera symbols in
// FE public/floor-plans/A1-G.png (2356x785) and A1-1.png (2356x597).
// Provisional visual alignment: physical device-to-symbol assignment still requires
// confirmation against the numbered installation drawing. Preserve all angles.
export const A1_MARKER_ALIGNMENT = [
  { code: 'G-1', floor: 'A1 - Tầng G', before: [177, 173], after: [89, 167] },
  { code: 'G-2', floor: 'A1 - Tầng G', before: [216, 159], after: [131, 173] },
  { code: 'G-3', floor: 'A1 - Tầng G', before: [214, 181], after: [131, 182] },
  { code: 'G-4', floor: 'A1 - Tầng G', before: [504, 148], after: [498, 141] },
  { code: 'G-5', floor: 'A1 - Tầng G', before: [431, 189], after: [403, 189] },
  { code: 'G-6', floor: 'A1 - Tầng G', before: [576, 188], after: [594, 191] },
  { code: 'G-7', floor: 'A1 - Tầng G', before: [794, 178], after: [865, 182] },
  { code: 'G-8', floor: 'A1 - Tầng G', before: [802, 159], after: [865, 173] },
  { code: 'G-9', floor: 'A1 - Tầng G', before: [832, 174], after: [907, 167] },
  { code: 'T1-1', floor: 'A1 - Tầng 1', before: [215, 160], after: [135, 127] },
  { code: 'T1-2', floor: 'A1 - Tầng 1', before: [444, 174], after: [426, 148] },
  { code: 'T1-3', floor: 'A1 - Tầng 1', before: [457, 179], after: [440, 157] },
  { code: 'T1-4', floor: 'A1 - Tầng 1', before: [550, 179], after: [558, 157] },
  { code: 'T1-5', floor: 'A1 - Tầng 1', before: [565, 174], after: [572, 148] },
  { code: 'T1-6', floor: 'A1 - Tầng 1', before: [794, 161], after: [862, 127] },
];

export class AlignA1CameraMarkersToFloorPlans20261213000001 implements MigrationInterface {
  name = 'AlignA1CameraMarkersToFloorPlans20261213000001';

  private async align(
    queryRunner: QueryRunner,
    reverse: boolean,
  ): Promise<void> {
    for (const marker of A1_MARKER_ALIGNMENT) {
      const from = reverse ? marker.after : marker.before;
      const to = reverse ? marker.before : marker.after;
      // Only replace the original seed coordinates. Never overwrite manual edits,
      // another floor assignment, or positions on a separately uploaded plan.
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
          marker.code,
          marker.floor,
          String(from[0]),
          to[0],
          to[1],
          String(from[1]),
        ],
      );
    }
  }

  async up(queryRunner: QueryRunner): Promise<void> {
    await this.align(queryRunner, false);
  }
  async down(queryRunner: QueryRunner): Promise<void> {
    await this.align(queryRunner, true);
  }
}
