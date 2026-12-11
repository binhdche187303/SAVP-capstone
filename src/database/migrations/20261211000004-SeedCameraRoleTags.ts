import { MigrationInterface, QueryRunner } from 'typeorm';

const TAGS_BY_CODE: Record<string, string[]> = {
  // Khối A1 - Tầng trệt (chỉ hành lang)
  'G-1': ['Hành lang'],
  'G-2': ['Hành lang'],
  'G-3': ['Hành lang'],
  'G-4': ['Hành lang'],
  'G-5': ['Hành lang'],
  'G-6': ['Hành lang'],
  'G-7': ['Hành lang'],
  'G-8': ['Hành lang'],
  'G-9': ['Hành lang'],
  // Khối A1 - Lầu 1 (T1-2 kiêm Phòng họp 103, T1-5 kiêm Phòng 102)
  'T1-1': ['Hành lang'],
  'T1-2': ['Phòng họp 103', 'Hành lang'],
  'T1-3': ['Hành lang'],
  'T1-4': ['Hành lang'],
  'T1-5': ['Phòng 102', 'Hành lang'],
  'T1-6': ['Hành lang'],
  // Khối A1 - Lầu 2 (T2-1 kiêm Phòng 204)
  'T2-1': ['Phòng 204', 'Hành lang'],
  // Hội trường - Lầu 1
  'HT-1': ['Hội trường'],
  'HT-2': ['Hội trường'],
  // Khối B1 - Tầng trệt
  'B1-1': ['Hành lang'],
  'B1-2': ['Hành lang'],
  // Các cổng
  'Gate1-1': ['Cổng'],
  'Gate1-2': ['Cổng'],
  'Gate1-3': ['Cổng'],
  'Gate2-1': ['Cổng'],
  'Gate2-2': ['Cổng'],
  'Gate2-3': ['Cổng'],
  'Gate2-4': ['Cổng'],
  'Gate2A-1': ['Cổng'],
  'Gate2A-2': ['Cổng'],
  'Gate2A-3': ['Cổng'],
  'Gate3-1': ['Cổng'],
  'Gate3-2': ['Cổng'],
};

/**
 * Bổ sung tag vai trò/phạm vi quan sát (Hành lang, Phòng họp, Hội trường, Cổng)
 * cho 32 camera để hiển thị đồng bộ ở /guard/live và /system-admin/devices.
 * Giữ nguyên mọi tag tùy chỉnh đã có trên thiết bị.
 */
export class SeedCameraRoleTags20261211000004 implements MigrationInterface {
  name = 'SeedCameraRoleTags20261211000004';

  async up(q: QueryRunner): Promise<void> {
    for (const [code, defaultTags] of Object.entries(TAGS_BY_CODE)) {
      const rows = (await q.query(
        `SELECT id, metadata_json FROM iot_devices WHERE lower(device_code) = lower($1) LIMIT 1`,
        [code],
      )) as Array<{
        id: string;
        metadata_json: Record<string, unknown> | null;
      }>;
      if (!rows[0]) continue;

      const existingTags = Array.isArray(rows[0].metadata_json?.tags)
        ? (rows[0].metadata_json.tags as unknown[])
            .map((t) => String(t).trim())
            .filter(Boolean)
        : [];
      const merged = [...new Set([...defaultTags, ...existingTags])];

      await q.query(
        `UPDATE iot_devices
            SET metadata_json = COALESCE(metadata_json, '{}'::jsonb) || jsonb_build_object('tags', $2::jsonb),
                updated_at = NOW()
          WHERE id = $1`,
        [rows[0].id, JSON.stringify(merged)],
      );
    }
  }

  async down(): Promise<void> {
    // Không tự xóa tag đã gắn trên thiết bị thật.
  }
}
