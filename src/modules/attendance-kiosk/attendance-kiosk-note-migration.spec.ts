import { QueryRunner } from 'typeorm';
import { AddKioskNoteAndSoftDelete20261223000005 } from '../../database/migrations/20261223000005-AddKioskNoteAndSoftDelete.js';

describe('AddKioskNoteAndSoftDelete migration', () => {
  it.each(['up', 'down'] as const)(
    '%s: chỉ đổi cột của bảng máy, không đụng lượt quét',
    async (direction) => {
      const query = jest.fn<Promise<unknown>, [string]>(() =>
        Promise.resolve(),
      );
      await new AddKioskNoteAndSoftDelete20261223000005()[direction]({
        query,
      } as unknown as QueryRunner);
      const sql = query.mock.calls.map(([s]) => s).join(';');
      expect(sql).toMatch(/^ALTER TABLE attendance_kiosks /);
      expect(sql).toMatch(/note/);
      expect(sql).toMatch(/deleted_at/);
      expect(sql).not.toMatch(/scans|DROP TABLE|DELETE/);
    },
  );
});
