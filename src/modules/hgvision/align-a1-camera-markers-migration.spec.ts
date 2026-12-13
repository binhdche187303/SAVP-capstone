import { QueryRunner } from 'typeorm';
import {
  A1_NUMBERED_POINTS,
  MatchA1CameraPointsToNumberedDrawing20261213000002,
} from '../../database/migrations/20261213000002-MatchA1CameraPointsToNumberedDrawing';
import {
  A1_MARKER_ALIGNMENT,
  AlignA1CameraMarkersToFloorPlans20261213000001,
} from '../../database/migrations/20261213000001-AlignA1CameraMarkersToFloorPlans';

describe('A1 floor-plan marker alignment', () => {
  it('matches six corrected camera codes to their numbered drawing points', async () => {
    const query = jest.fn().mockResolvedValue([]);
    await new MatchA1CameraPointsToNumberedDrawing20261213000002().up({ query } as unknown as QueryRunner);
    expect(query).toHaveBeenCalledTimes(6);
    for (const [sql, values] of query.mock.calls) {
      const p = A1_NUMBERED_POINTS.find(point => point.code === values[0])!;
      expect(sql).toContain("metadata_json->>'drawing_no' = $7");
      expect(sql).toContain('config_json ? $2');
      expect(values).toEqual([p.code, p.floor, String(p.before[0]), p.after[0], p.after[1], String(p.before[1]), p.drawing]);
    }
    expect(A1_NUMBERED_POINTS.find(p => p.code === 'G-4')?.after).toEqual([403, 189]);
    expect(A1_NUMBERED_POINTS.find(p => p.code === 'T1-4')?.after).toEqual([862, 127]);
  });

  it('reverts the numbered assignment without replacing subsequent manual positions', async () => {
    const query = jest.fn().mockResolvedValue([]);
    await new MatchA1CameraPointsToNumberedDrawing20261213000002().down({ query } as unknown as QueryRunner);
    for (const [, values] of query.mock.calls) {
      const p = A1_NUMBERED_POINTS.find(point => point.code === values[0])!;
      expect(values).toEqual([p.code, p.floor, String(p.after[0]), p.before[0], p.before[1], String(p.after[1]), p.drawing]);
    }
  });

  it('updates only original coordinates on the corresponding default floor plan', async () => {
    const query = jest.fn().mockResolvedValue([]);
    await new AlignA1CameraMarkersToFloorPlans20261213000001().up({ query } as unknown as QueryRunner);
    expect(query).toHaveBeenCalledTimes(15);
    for (const [sql, values] of query.mock.calls) {
      expect(sql).toContain("metadata_json->'layout'->>'floor_key' = $2");
      expect(sql).toContain("metadata_json->'layout'->>'x' = $3");
      expect(sql).toContain("metadata_json->'layout'->>'y' = $6");
      expect(sql).toContain("config_json ? $2");
      const marker = A1_MARKER_ALIGNMENT.find(p => p.code === values[0])!;
      expect(values).toEqual([marker.code, marker.floor, String(marker.before[0]), marker.after[0], marker.after[1], String(marker.before[1])]);
      expect(sql).not.toContain("'{layout,angle}'");
    }
  });

  it('reverts only positions still matching this alignment', async () => {
    const query = jest.fn().mockResolvedValue([]);
    await new AlignA1CameraMarkersToFloorPlans20261213000001().down({ query } as unknown as QueryRunner);
    for (const [, values] of query.mock.calls) {
      const marker = A1_MARKER_ALIGNMENT.find(p => p.code === values[0])!;
      expect(values).toEqual([marker.code, marker.floor, String(marker.after[0]), marker.before[0], marker.before[1], String(marker.after[1])]);
    }
  });
});
