import type { Contour } from '../algorithms/marchingSquares';
import { extractLevelContour, extractLevelIslands } from '../views/levelView';

export interface LevelCurveEntry {
  level: number;
  contour: Contour;
  islands?: Contour[];
}

export interface FractalLevelParams {
  level: number;
  iter: number;
  res: number;
}

interface ContourStackCache {
  coarseCells: number;
  subdiv: number;
  maxIter: number;
  byLevel: Map<number, { contour: Contour | null; islands: Contour[] }>;
}

let stackCache: ContourStackCache | null = null;

function getCachedLevelContour(
  level: number,
  maxIter: number,
  coarseCells: number,
  subdiv: number,
): { contour: Contour | null; islands: Contour[] } {
  if (
    !stackCache ||
    stackCache.coarseCells !== coarseCells ||
    stackCache.subdiv !== subdiv ||
    stackCache.maxIter !== maxIter
  ) {
    stackCache = {
      coarseCells,
      subdiv,
      maxIter,
      byLevel: new Map(),
    };
  }
  const key = Math.round(level * 1e4) / 1e4;
  if (stackCache.byLevel.has(key)) {
    return stackCache.byLevel.get(key)!;
  }
  const contour = extractLevelContour(key, maxIter, coarseCells, subdiv);
  const islands = extractLevelIslands(key, maxIter, coarseCells, subdiv);
  const entry = { contour, islands };
  stackCache.byLevel.set(key, entry);
  return entry;
}

/**
 * Extract level-set contours from level `2` up to `maxLevel`:
 * - levels `2 .. 5` in steps of `1`
 * - levels `> 5` in steps of `10` (`15, 25, ...`)
 * - plus `maxLevel` itself when not already included.
 */
export function buildLevelStack(
  maxLevel: number,
  maxIter: number,
  res = 1,
  subdiv = 4,
): LevelCurveEntry[] {
  const clampedMax = Math.max(0, maxLevel);
  if (clampedMax < 2) return [];

  const coarseCells = Math.max(16, Math.round(128 * res));
  const effectiveMaxIter = Math.max(maxIter, 52, Math.ceil(clampedMax) + 1);
  const entries: LevelCurveEntry[] = [];

  const sampledLevels: number[] = [];
  for (let lvl = 2; lvl <= Math.min(5, Math.floor(clampedMax)); lvl++) {
    sampledLevels.push(lvl);
  }
  for (let lvl = 15; lvl <= Math.floor(clampedMax); lvl += 10) {
    sampledLevels.push(lvl);
  }
  const lastSampled = sampledLevels.length > 0 ? sampledLevels[sampledLevels.length - 1] : 0;
  if (clampedMax - lastSampled > 1e-3) {
    sampledLevels.push(clampedMax);
  }

  for (const lvl of sampledLevels) {
    const { contour, islands } = getCachedLevelContour(lvl, effectiveMaxIter, coarseCells, subdiv);
    if (contour && contour.points.length >= 2) {
      entries.push({ level: lvl, contour, islands });
    }
  }

  return entries;
}

/** Build a level-set contour stack from `FractalLevelParams`, optionally dropping `peel` outer layers. */
export function buildFractalStack(fractal: FractalLevelParams, peel = 0): LevelCurveEntry[] {
  const entries = buildLevelStack(fractal.level, fractal.iter, fractal.res);
  return peel > 0 ? entries.slice(peel) : entries;
}
