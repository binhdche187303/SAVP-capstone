import type { HgvisionFaceSearchResult } from '../../hgvision/hgvision.client.js';

export interface FaceMatch {
  faceIdent: string;
  score: number;
}

/** Hơn người thứ hai dưới mức này thì coi như chưa chắc là ai. */
const MIN_LEAD = 0.05;
/** 0,85 - 0,80 = 0,04999… theo số thực của máy. */
const ROUNDING = 1e-9;

/** Người trong ảnh, hoặc null khi ảnh không có đúng một mặt hay kết quả chưa đủ chắc. */
export function pickMatch(
  result: HgvisionFaceSearchResult,
  minScore: number,
): FaceMatch | null {
  if (result.faceCount !== 1) return null;
  const [best, ...rest] = [...result.matches].sort((a, b) => b.score - a.score);
  if (!best || best.score < minScore) return null;
  const rival = rest.find((m) => m.faceIdent !== best.faceIdent);
  if (rival && best.score - rival.score < MIN_LEAD - ROUNDING) return null;
  return best;
}
