import { BufferAttribute, BufferGeometry, Color, ShapeUtils, Vector2 } from 'three';
import { PRINT_PREVIEW_PALETTE } from '../config';
import {
  expandContourOutward,
  extractCleanLevelIslands,
  pushTri,
} from '../utils/contours';
import {
  buildColoredGeometry,
  CENTER_RE,
  createPrintMesh,
  MM_PER_UNIT,
} from '../views/printableScene';
import type { STLResult } from '../utils/stl';
import { DEFAULT_BAND_THICKNESS_MM } from './band3dBuilder';
import {
  buildFractalStack,
  type FractalLevelParams,
  type LevelCurveEntry,
} from './levelStack';

/** Default angular segments for 180-degree half-shell surfaces of revolution. */
export const DEFAULT_REVOLVE_SEGMENTS = 32;

/** Stair-step cut plane geometry in mm. */
const STAIR_DEPTH_MM = 1.6;
const STAIR_STEP_LEN_MM = 10.0;
const STAIR_RAMP_MM = 1.2;

/** Spinning clearance and pivot spike/basin dimensions in mm. */
const PIVOT_CLEARANCE_MM = 0.5;
const PIVOT_SHOULDER_LEN_MM = 2.5;
const BOTTOM_PIN_BASE_RADIUS_MM = 2.8;
const BOTTOM_BASIN_RADIUS_MM = 3.6;
const BOTTOM_BASIN_DEPTH_MM = 1.0;
const BOTTOM_BASIN_LIP_MM = 0.6;

interface StairSpec {
  /** Strictly increasing x breakpoints where the piecewise-linear zCut(x) changes slope. */
  xs: number[];
  /** Corresponding zCut value at each breakpoint (xs[0] and xs[last] always have z = 0). */
  zs: number[];
}

/** Find the nearest x to `targetX` (within `maxSearch`) where both arcs cross x exactly once. */
function findNearestSingleCrossing(
  outerArc: ReadonlyArray<Vector2>,
  innerArc: ReadonlyArray<Vector2>,
  targetX: number,
  maxSearch = 2.5,
): number | null {
  const isSingle = (x: number): boolean =>
    countXCrossings(outerArc, x) === 1 &&
    countXCrossings(innerArc, x) === 1 &&
    countXCrossings(outerArc, x - 0.05) === 1 &&
    countXCrossings(innerArc, x - 0.05) === 1 &&
    countXCrossings(outerArc, x + 0.05) === 1 &&
    countXCrossings(innerArc, x + 0.05) === 1;
  if (isSingle(targetX)) return targetX;
  for (let d = 0.25; d <= maxSearch; d += 0.25) {
    if (isSingle(targetX + d)) return targetX + d;
    if (isSingle(targetX - d)) return targetX - d;
  }
  return null;
}

/**
 * Build a piecewise-linear stair-step wave `zCut(x)` supported where `r_inner >= minRadius`,
 * snapping each breakpoint `x` to a single-crossing location on both `outerArc` and `innerArc`
 * so concave bumps inside a plateau never prevent locking cuts (e.g. on the green level-15 shell).
 */
function buildStairSpecForShell(
  outerUpper: ReadonlyArray<Vector2>,
  innerUpper: ReadonlyArray<Vector2>,
  minRadius: number,
  depth: number,
): StairSpec {
  if (depth <= 0) return { xs: [], zs: [] };
  const outerArc = openUpperSeamArc(outerUpper);
  const innerArc = openUpperSeamArc(innerUpper);

  // Find the longest contiguous run along innerArc where r_inner >= minRadius (avoids narrow necks)
  let bestLo = 0;
  let bestHi = 0;
  let runMin = Infinity;
  let runMax = -Infinity;
  for (const p of innerArc) {
    if (p.y >= minRadius) {
      if (p.x < runMin) runMin = p.x;
      if (p.x > runMax) runMax = p.x;
      if (runMax - runMin > bestHi - bestLo) {
        bestLo = runMin;
        bestHi = runMax;
      }
    } else {
      runMin = Infinity;
      runMax = -Infinity;
    }
  }
  if (!(bestHi > bestLo)) return { xs: [], zs: [] };

  const pad = 2.0;
  const lo = bestLo + pad;
  const hi = bestHi - pad;
  const span = hi - lo;
  const minStep = span < 28 ? 7.0 : STAIR_STEP_LEN_MM;
  if (span < minStep + STAIR_RAMP_MM * 2) return { xs: [], zs: [] };

  const numSteps = Math.max(2, Math.floor((span - STAIR_RAMP_MM) / minStep));
  const stepPitch = (span - STAIR_RAMP_MM) / numSteps;
  const ramp = Math.min(STAIR_RAMP_MM, stepPitch * 0.25);

  const rawXs: number[] = [lo];
  const rawZs: number[] = [0];
  for (let s = 0; s < numSteps; s++) {
    const zVal = (s % 2 === 0 ? 1 : -1) * depth;
    const xStart = lo + s * stepPitch;
    const xEnd = xStart + stepPitch;
    rawXs.push(xStart + ramp);
    rawZs.push(zVal);
    if (xEnd > xStart + ramp + 1e-3) {
      rawXs.push(xEnd);
      rawZs.push(zVal);
    }
  }
  rawXs.push(hi);
  rawZs.push(0);

  // Snap every breakpoint to a single-crossing x while keeping xs strictly increasing
  const xs: number[] = [];
  const zs: number[] = [];
  for (let i = 0; i < rawXs.length; i++) {
    const snapped = findNearestSingleCrossing(outerArc, innerArc, rawXs[i]);
    if (snapped === null) continue;
    if (xs.length > 0 && snapped <= xs[xs.length - 1] + 0.1) continue;
    xs.push(snapped);
    zs.push(rawZs[i]);
  }
  if (xs.length < 4) return { xs: [], zs: [] };
  // Ensure clean z = 0 endpoints
  zs[0] = 0;
  zs[zs.length - 1] = 0;
  return { xs, zs };
}

/** Evaluate the exact piecewise-linear stair-step `zCut(x)` from `spec`. */
function evalStairZ(x: number, spec: StairSpec): number {
  const { xs, zs } = spec;
  if (xs.length < 2) return 0;
  if (x <= xs[0]) return 0;
  if (x >= xs[xs.length - 1]) return 0;
  for (let i = 0; i < xs.length - 1; i++) {
    if (x <= xs[i + 1]) {
      const span = xs[i + 1] - xs[i];
      if (span <= 1e-9) return zs[i + 1];
      const t = (x - xs[i]) / span;
      return zs[i] + t * (zs[i + 1] - zs[i]);
    }
  }
  return 0;
}

/** Count how many times an open polyline `arc` crosses vertical line `x = bx`. */
function countXCrossings(arc: ReadonlyArray<Vector2>, bx: number): number {
  let count = 0;
  for (let i = 0; i < arc.length - 1; i++) {
    const ax = arc[i].x;
    const bx2 = arc[i + 1].x;
    if ((ax <= bx && bx2 > bx) || (bx2 <= bx && ax > bx)) count++;
  }
  return count;
}

/** Insert exact intersection vertices at every x in `breakpoints` along non-axis edges of `poly`. */
function insertXBreakpoints(
  poly: ReadonlyArray<Vector2>,
  breakpoints: ReadonlyArray<number>,
): Vector2[] {
  if (poly.length < 3 || breakpoints.length === 0) return [...poly];
  const out: Vector2[] = [];
  const n = poly.length;

  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    out.push(a);
    if (a.y === 0 && b.y === 0) continue;

    const dx = b.x - a.x;
    if (Math.abs(dx) < 1e-6) continue;

    const ts: number[] = [];
    for (const bx of breakpoints) {
      const t = (bx - a.x) / dx;
      if (t > 1e-5 && t < 1 - 1e-5) {
        ts.push(t);
      }
    }
    if (ts.length > 0) {
      ts.sort((u, v) => u - v);
      for (const t of ts) {
        out.push(new Vector2(a.x + t * dx, a.y + t * (b.y - a.y)));
      }
    }
  }
  return out;
}

/** Clip a closed 2D polygon to the upper half-plane `y >= 0` (Sutherland-Hodgman). */
function clipPolygonUpperHalf(poly: ReadonlyArray<Vector2>): Vector2[] {
  if (poly.length < 3) return [];
  const out: Vector2[] = [];
  const n = poly.length;

  const snap = (p: Vector2): Vector2 =>
    Math.abs(p.y) < 1e-3 ? new Vector2(p.x, 0) : new Vector2(p.x, p.y);

  for (let i = 0; i < n; i++) {
    const a = snap(poly[i]);
    const b = snap(poly[(i + 1) % n]);
    const aIn = a.y >= 0;
    const bIn = b.y >= 0;

    if (aIn && bIn) {
      out.push(b);
    } else if (aIn && !bIn) {
      const t = a.y / (a.y - b.y);
      out.push(new Vector2(a.x + t * (b.x - a.x), 0));
    } else if (!aIn && bIn) {
      const t = a.y / (a.y - b.y);
      out.push(new Vector2(a.x + t * (b.x - a.x), 0));
      out.push(b);
    }
  }

  const clean: Vector2[] = [];
  for (const p of out) {
    const prev = clean[clean.length - 1];
    if (!prev || Math.hypot(p.x - prev.x, p.y - prev.y) > 1e-4) {
      clean.push(p);
    }
  }
  if (clean.length > 1) {
    const first = clean[0];
    const last = clean[clean.length - 1];
    if (Math.hypot(first.x - last.x, first.y - last.y) <= 1e-4) {
      clean.pop();
    }
  }
  return clean.length >= 3 && Math.abs(ShapeUtils.area(clean)) >= 1e-3 ? clean : [];
}

/** Clip a closed 2D polygon to `x <= maxX` (Sutherland-Hodgman). */
function clipPolygonMaxX(poly: ReadonlyArray<Vector2>, maxX: number): Vector2[] {
  if (poly.length < 3) return [];
  const out: Vector2[] = [];
  const n = poly.length;

  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    const aIn = a.x <= maxX + 1e-5;
    const bIn = b.x <= maxX + 1e-5;

    if (aIn && bIn) {
      out.push(new Vector2(Math.min(b.x, maxX), b.y));
    } else if (aIn && !bIn) {
      const t = (maxX - a.x) / (b.x - a.x);
      out.push(new Vector2(maxX, a.y + t * (b.y - a.y)));
    } else if (!aIn && bIn) {
      const t = (maxX - a.x) / (b.x - a.x);
      out.push(new Vector2(maxX, a.y + t * (b.y - a.y)));
      out.push(new Vector2(b.x, b.y));
    }
  }

  const clean: Vector2[] = [];
  for (const p of out) {
    const y = Math.abs(p.y) < 1e-3 ? 0 : p.y;
    const prev = clean[clean.length - 1];
    if (!prev || Math.hypot(p.x - prev.x, y - prev.y) > 1e-4) {
      clean.push(new Vector2(p.x, y));
    }
  }
  if (clean.length > 1) {
    const first = clean[0];
    const last = clean[clean.length - 1];
    if (Math.hypot(first.x - last.x, first.y - last.y) <= 1e-4) {
      clean.pop();
    }
  }
  return clean.length >= 3 && Math.abs(ShapeUtils.area(clean)) >= 1e-3 ? clean : [];
}

/** Clip a closed 2D polygon to `x >= minX` (Sutherland-Hodgman). */
function clipPolygonMinX(poly: ReadonlyArray<Vector2>, minX: number): Vector2[] {
  if (poly.length < 3) return [];
  const out: Vector2[] = [];
  const n = poly.length;

  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    const aIn = a.x >= minX - 1e-5;
    const bIn = b.x >= minX - 1e-5;

    if (aIn && bIn) {
      out.push(new Vector2(Math.max(b.x, minX), b.y));
    } else if (aIn && !bIn) {
      const t = (minX - a.x) / (b.x - a.x);
      out.push(new Vector2(minX, a.y + t * (b.y - a.y)));
    } else if (!aIn && bIn) {
      const t = (minX - a.x) / (b.x - a.x);
      out.push(new Vector2(minX, a.y + t * (b.y - a.y)));
      out.push(new Vector2(b.x, b.y));
    }
  }

  const clean: Vector2[] = [];
  for (const p of out) {
    const y = Math.abs(p.y) < 1e-3 ? 0 : p.y;
    const prev = clean[clean.length - 1];
    if (!prev || Math.hypot(p.x - prev.x, y - prev.y) > 1e-4) {
      clean.push(new Vector2(p.x, y));
    }
  }
  if (clean.length > 1) {
    const first = clean[0];
    const last = clean[clean.length - 1];
    if (Math.hypot(first.x - last.x, first.y - last.y) <= 1e-4) {
      clean.pop();
    }
  }
  return clean.length >= 3 && Math.abs(ShapeUtils.area(clean)) >= 1e-3 ? clean : [];
}

/**
 * Reshape the top tip (`min x`, `y = 0`) of an axial upper-half polygon into a conical
 * pivot spike ending at `(tipX, 0)` with shoulder at `shoulderX > tipX`.
 */
function shapeTopPivotSpike(
  poly: ReadonlyArray<Vector2>,
  tipX: number,
  shoulderX: number,
  wantCW: boolean,
): Vector2[] {
  const clipped = clipPolygonMinX(poly, shoulderX);
  if (clipped.length < 3) return [...poly];
  const arc = openUpperSeamArc(clipped);
  if (arc.length < 3) return [...poly];
  // Last point of openUpperSeamArc is the top (leftmost) y = 0 axis vertex
  const updated = arc.map((p, idx) =>
    idx === arc.length - 1 ? new Vector2(tipX, 0) : new Vector2(p.x, p.y),
  );
  const isCW = ShapeUtils.isClockWise(updated);
  return isCW === wantCW ? updated : updated.reverse();
}

/**
 * Shape an outer layer's inner top socket to hug the nested child's conical top pivot
 * spike with uniform radial + axial clearance (`targetShoulderR`).
 */
function shapeTopPivotSocket(
  innerPoly: ReadonlyArray<Vector2>,
  tipX: number,
  shoulderX: number,
  targetShoulderR: number,
): Vector2[] {
  const blendX = shoulderX + 1.5;
  const clipped = clipPolygonMinX(innerPoly, blendX);
  if (clipped.length < 3) return [...innerPoly];
  const arc = openUpperSeamArc(clipped);
  if (arc.length < 3) return [...innerPoly];

  const blendPt = arc[arc.length - 2];
  const socketR = Math.min(blendPt.y, targetShoulderR);
  const updated = [
    ...arc.slice(0, arc.length - 1).map((p) => new Vector2(p.x, p.y)),
    new Vector2(shoulderX, socketR),
    new Vector2(tipX, 0),
  ];
  return ShapeUtils.isClockWise(updated) ? updated : updated.reverse();
}

/**
 * Add an artificial conical pivot spike at the bottom (`max x`, `y = 0`) of an axial outer
 * upper-half polygon, extending down to `(tipX, 0)` from `y >= pinBaseRadius`.
 */
function addBottomPivotSpike(
  outerPoly: ReadonlyArray<Vector2>,
  tipX: number,
  pinBaseRadius = BOTTOM_PIN_BASE_RADIUS_MM,
): Vector2[] {
  const arc = openUpperSeamArc(outerPoly);
  if (arc.length < 3) return [...outerPoly];
  const curBottomX = arc[0].x;
  if (tipX <= curBottomX + 0.2) return [...outerPoly];

  let baseIdx = 1;
  while (baseIdx < arc.length - 2 && arc[baseIdx].y < pinBaseRadius) {
    baseIdx++;
  }
  const prev = arc[baseIdx - 1];
  const curr = arc[baseIdx];
  const frac =
    curr.y > prev.y + 1e-5
      ? Math.max(0, Math.min(1, (pinBaseRadius - prev.y) / (curr.y - prev.y)))
      : 1;
  const rimX = prev.x + frac * (curr.x - prev.x);
  const rimY = prev.y + frac * (curr.y - prev.y);
  if (rimX >= tipX - 0.1) return [...outerPoly];

  const rest = frac < 1 - 1e-4 ? [new Vector2(rimX, rimY), ...arc.slice(baseIdx)] : arc.slice(baseIdx);
  const updated = [new Vector2(tipX, 0), ...rest.map((p) => new Vector2(p.x, p.y))];
  return ShapeUtils.isClockWise(updated) ? updated.reverse() : updated;
}

/**
 * Carve a smooth sinusoidal bowl-shaped basin with a raised sinusoidal lip around it
 * at the bottom (`max x`, `y = 0`) of an axial inner upper-half polygon so the next
 * inner layer's bottom pivot spike centers and spins stably.
 */
function addBottomBasin(
  innerPoly: ReadonlyArray<Vector2>,
  basinRadius = BOTTOM_BASIN_RADIUS_MM,
  basinDepth = BOTTOM_BASIN_DEPTH_MM,
  maxAllowedX = Infinity,
  lipHeight = BOTTOM_BASIN_LIP_MM,
): Vector2[] {
  const arc = openUpperSeamArc(innerPoly);
  if (arc.length < 3) return [...innerPoly];

  let baseIdx = 1;
  while (baseIdx < arc.length - 2 && arc[baseIdx].y < basinRadius) {
    baseIdx++;
  }
  const prev = arc[baseIdx - 1];
  const curr = arc[baseIdx];
  const frac =
    curr.y > prev.y + 1e-5
      ? Math.max(0, Math.min(1, (basinRadius - prev.y) / (curr.y - prev.y)))
      : 1;
  const rimX = prev.x + frac * (curr.x - prev.x);
  const rimY = prev.y + frac * (curr.y - prev.y);
  const depth = Math.min(basinDepth, Math.max(0, maxAllowedX - rimX));
  if (depth <= 0.15) return [...innerPoly];

  // Smooth C1 sinusoidal profile: basin center (+depth) -> raised lip crest (-lipHeight) -> floor (0)
  const steps = 16;
  const bowl: Vector2[] = [];
  for (let k = 0; k < steps; k++) {
    const t = k / steps;
    const y = t * rimY;
    let dx: number;
    if (t <= 0.5) {
      const u = t / 0.5;
      dx = ((depth + lipHeight) * 0.5) * Math.cos(Math.PI * u) + (depth - lipHeight) * 0.5;
    } else {
      const v = (t - 0.5) / 0.5;
      dx = (-lipHeight * 0.5) * (1 + Math.cos(Math.PI * v));
    }
    bowl.push(new Vector2(rimX + dx, y));
  }

  const rest = frac < 1 - 1e-4 ? [new Vector2(rimX, rimY), ...arc.slice(baseIdx)] : arc.slice(baseIdx);
  const updated = [...bowl, ...rest.map((p) => new Vector2(p.x, p.y))];
  return ShapeUtils.isClockWise(updated) ? updated : updated.reverse();
}

/**
 * Compute the stair-stepped seam `(x, ySeam, zCut)` for a profile vertex `(x, r)`.
 * Because `spec` is supported only where `r_inner >= 3.2 mm`, `|zCut| < 0.55 * r` holds
 * uniformly for both outer and inner boundaries without clamping distortion.
 */
function seamPointAt(x: number, r: number, spec: StairSpec): { ySeam: number; zCut: number } {
  if (r <= 1e-5) return { ySeam: 0, zCut: 0 };
  const rawZ = evalStairZ(x, spec);
  const maxZ = 0.55 * r;
  const zCut = Math.max(-maxZ, Math.min(maxZ, rawZ));
  const ySeam = Math.sqrt(Math.max(0, r * r - zCut * zCut));
  return { ySeam, zCut };
}

/**
 * Rotate a closed CCW upper-half seam polygon `(x, y >= 0)` so its open `y >= 0` arc runs
 * cleanly from `ordered[0]` (right axis endpoint) to `ordered[n-1]` (left axis endpoint),
 * with the `y = 0` closing segment between `ordered[n-1]` and `ordered[0]` excluded.
 */
function openUpperSeamArc(upperSeam: ReadonlyArray<Vector2>): Vector2[] {
  const ccw = ShapeUtils.isClockWise(upperSeam) ? [...upperSeam].reverse() : [...upperSeam];
  const n = ccw.length;
  let start = 0;
  for (let i = 0; i < n; i++) {
    if (ccw[i].y === 0 && ccw[(i - 1 + n) % n].y === 0) {
      start = i;
      break;
    }
  }
  return start === 0 ? ccw : [...ccw.slice(start), ...ccw.slice(0, start)];
}

/** Extract the sub-polyline of an open `arc` whose segments lie within `[lo, hi]` in `x`. */
function sliceArcRangeX(
  arc: ReadonlyArray<Vector2>,
  lo: number | null,
  hi: number | null,
): Vector2[] {
  const out: Vector2[] = [];
  const inRange = (x: number): boolean =>
    (lo === null || x >= lo - 1e-5) && (hi === null || x <= hi + 1e-5);

  for (let i = 0; i < arc.length - 1; i++) {
    const a = arc[i];
    const b = arc[i + 1];
    if (inRange(a.x) && inRange(b.x)) {
      if (out.length === 0 || out[out.length - 1] !== a) {
        out.push(a);
      }
      out.push(b);
    }
  }
  return out;
}

/**
 * Revolve a closed 2D profile `(x, r >= 0)` between the stair-stepped seam angles
 * (`z >= zCut` for back half, `z <= zCut` for front half).
 */
function revolveProfileStepped(
  positions: number[],
  colors: number[],
  profile: ReadonlyArray<Vector2>,
  segments: number,
  spec: StairSpec,
  frontFace: boolean,
  rgb: [number, number, number],
): void {
  const n = profile.length;
  if (n < 3) return;
  const [rCol, gCol, bCol] = rgb;

  const verts = profile.map((p) => {
    const { ySeam, zCut } = seamPointAt(p.x, p.y, spec);
    if (p.y <= 1e-5) {
      return { ySeam: 0, zCut: 0, tStart: 0, tEnd: 0 };
    }
    const alpha = Math.acos(Math.max(-1, Math.min(1, zCut / p.y)));
    return frontFace
      ? { ySeam, zCut, tStart: alpha, tEnd: Math.PI * 2 - alpha }
      : { ySeam, zCut, tStart: -alpha, tEnd: alpha };
  });

  const ringPoint = (
    p: Vector2,
    v: { ySeam: number; zCut: number; tStart: number; tEnd: number },
    k: number,
  ): [number, number] => {
    if (k === 0) {
      return [frontFace ? v.ySeam : -v.ySeam, v.zCut];
    }
    if (k === segments) {
      return [frontFace ? -v.ySeam : v.ySeam, v.zCut];
    }
    const t = v.tStart + (k / segments) * (v.tEnd - v.tStart);
    return [p.y * Math.sin(t), p.y * Math.cos(t)];
  };

  for (let i = 0; i < n; i++) {
    const a = profile[i];
    const b = profile[(i + 1) % n];
    const va = verts[i];
    const vb = verts[(i + 1) % n];
    const aOnAxis = a.y <= 1e-5;
    const bOnAxis = b.y <= 1e-5;

    if (aOnAxis && bOnAxis) continue;

    for (let k = 0; k < segments; k++) {
      const k1 = k + 1;
      if (aOnAxis) {
        const [y0, z0] = ringPoint(b, vb, k);
        const [y1, z1] = ringPoint(b, vb, k1);
        pushTri(positions, colors, a.x, 0, 0, b.x, y1, z1, b.x, y0, z0, rCol, gCol, bCol);
      } else if (bOnAxis) {
        const [y0, z0] = ringPoint(a, va, k);
        const [y1, z1] = ringPoint(a, va, k1);
        pushTri(positions, colors, a.x, y0, z0, a.x, y1, z1, b.x, 0, 0, rCol, gCol, bCol);
      } else {
        const [ay0, az0] = ringPoint(a, va, k);
        const [ay1, az1] = ringPoint(a, va, k1);
        const [by0, bz0] = ringPoint(b, vb, k);
        const [by1, bz1] = ringPoint(b, vb, k1);
        pushTri(positions, colors, a.x, ay0, az0, b.x, by1, bz1, b.x, by0, bz0, rCol, gCol, bCol);
        pushTri(positions, colors, a.x, ay0, az0, a.x, ay1, az1, b.x, by1, bz1, rCol, gCol, bCol);
      }
    }
  }
}

/** Triangulate a single planar slab `(ccwOuter, cwInner)` where `z = evalStairZ(x, spec)` is linear. */
function triangulatePlanarSlab(
  positions: number[],
  colors: number[],
  ccwOuter: Vector2[],
  cwInner: Vector2[],
  spec: StairSpec,
  frontFace: boolean,
  rgb: [number, number, number],
): void {
  if (ccwOuter.length < 3) return;
  const holes = cwInner.length >= 3 ? [cwInner] : [];
  const allPts = holes.length > 0 ? ccwOuter.concat(cwInner) : ccwOuter;
  const tris = ShapeUtils.triangulateShape(ccwOuter, holes);
  const [r, g, b] = rgb;

  for (const [ia, ib, ic] of tris) {
    const va = allPts[ia];
    const vb = allPts[ib];
    const vc = allPts[ic];
    const za = evalStairZ(va.x, spec);
    const zb = evalStairZ(vb.x, spec);
    const zc = evalStairZ(vc.x, spec);
    if (frontFace) {
      pushTri(positions, colors, va.x, va.y, za, vb.x, vb.y, zb, vc.x, vc.y, zc, r, g, b);
    } else {
      pushTri(positions, colors, va.x, va.y, za, vc.x, vc.y, zc, vb.x, vb.y, zb, r, g, b);
    }
  }
}

/**
 * Cap the stair-stepped cut face slab-by-slab along the `spec.xs` breakpoints so every
 * triangle lies strictly on a single flat plane (plateau or ramp) with zero cross-step spikes.
 */
function addSteppedCutCap(
  positions: number[],
  colors: number[],
  outerUpper: ReadonlyArray<Vector2>,
  innerUpper: ReadonlyArray<Vector2>,
  spec: StairSpec,
  frontFace: boolean,
  rgb: [number, number, number],
): void {
  const toSeam2D = (pts: ReadonlyArray<Vector2>): Vector2[] =>
    pts.map((p) => {
      const { ySeam } = seamPointAt(p.x, p.y, spec);
      return new Vector2(p.x, ySeam);
    });

  const outerSeam = toSeam2D(outerUpper);
  const innerSeam = toSeam2D(innerUpper);

  const ensureCCW = (pts: Vector2[]): Vector2[] =>
    ShapeUtils.isClockWise(pts) ? [...pts].reverse() : [...pts];
  const ensureCW = (pts: Vector2[]): Vector2[] =>
    ShapeUtils.isClockWise(pts) ? [...pts] : [...pts].reverse();

  const touchesAxis = outerSeam.some((p) => p.y === 0);
  if (!touchesAxis) {
    // Off-axis island (y > 0 everywhere): stair spec is empty, cap +y and -y annuli directly
    triangulatePlanarSlab(
      positions,
      colors,
      ensureCCW(outerSeam),
      ensureCW(innerSeam),
      spec,
      frontFace,
      rgb,
    );
    const negOuter = outerSeam.map((p) => new Vector2(p.x, -p.y));
    const negInner = innerSeam.map((p) => new Vector2(p.x, -p.y));
    triangulatePlanarSlab(
      positions,
      colors,
      ensureCCW(negOuter),
      ensureCW(negInner),
      spec,
      frontFace,
      rgb,
    );
    return;
  }

  const outerArc = openUpperSeamArc(outerSeam);
  const innerArc = openUpperSeamArc(innerSeam);

  // Build slab x-intervals covering (-inf, xs[0]], [xs[0], xs[1]], ..., [xs[last], +inf)
  const bounds: Array<[number | null, number | null]> =
    spec.xs.length < 2
      ? [[null, null]]
      : [
          [null, spec.xs[0]],
          ...spec.xs.slice(0, -1).map((x, i): [number, number] => [x, spec.xs[i + 1]]),
          [spec.xs[spec.xs.length - 1], null],
        ];

  for (const [lo, hi] of bounds) {
    const oSlice = sliceArcRangeX(outerArc, lo, hi);
    const iSlice = sliceArcRangeX(innerArc, lo, hi);
    if (oSlice.length < 2) continue;

    // Combine outer slice (right->left) + reversed inner slice (left->right) into a hole-free simple polygon
    const posPoly = ensureCCW(oSlice.concat([...iSlice].reverse()));
    triangulatePlanarSlab(positions, colors, posPoly, [], spec, frontFace, rgb);

    const negPoly = ensureCCW(posPoly.map((p) => new Vector2(p.x, -p.y)));
    triangulatePlanarSlab(positions, colors, negPoly, [], spec, frontFace, rgb);
  }
}

interface PreparedShell {
  peelOrder: number;
  outer: Vector2[];
  inner: Vector2[];
  spec: StairSpec;
  rgb: [number, number, number];
}

/**
 * Prepare all visible nested shell profiles (outermost flattened at the base) and the shared
 * `baseOffsetY` so every layer sits at its exact nested height regardless of `peel`.
 */
function prepareRevolveShells(
  entries: ReadonlyArray<LevelCurveEntry>,
  mmPerUnit: number,
  centerRe: number,
  bandThicknessMm: number,
): { shells: PreparedShell[]; baseOffsetY: number } {
  const levelIslands = extractCleanLevelIslands(entries, mmPerUnit, centerRe);
  const palette = [...new Set(PRINT_PREVIEW_PALETTE)];
  let visibleIndex = 0;

  interface RawLayer {
    visibleIndex: number;
    islands: Array<{ outer: Vector2[]; inner: Vector2[] }>;
    rgb: [number, number, number];
  }

  const layers: RawLayer[] = [];

  for (let i = entries.length - 1; i >= 0; i--) {
    const layerIndex = entries.length - 1 - i;
    // Drop the outermost layer (i=0) when multiple levels exist and outer black layer (layerIndex=2)
    if ((entries.length > 1 && i === 0) || layerIndex === 2) continue;
    const islands = levelIslands[i];
    if (islands.length === 0) continue;

    const c = new Color(palette[visibleIndex % palette.length]);
    const rgb: [number, number, number] = [c.r, c.g, c.b];
    const builtIslands: Array<{ outer: Vector2[]; inner: Vector2[] }> = [];

    for (const pts of islands) {
      const ccwInner = ShapeUtils.isClockWise(pts) ? [...pts].reverse() : pts;
      const outer = expandContourOutward(ccwInner, bandThicknessMm);
      const outerUpper = clipPolygonUpperHalf(outer);
      const innerUpper = clipPolygonUpperHalf(ccwInner);
      if (outerUpper.length < 3 || innerUpper.length < 3) continue;

      const ccwOuterUpper = ShapeUtils.isClockWise(outerUpper)
        ? [...outerUpper].reverse()
        : outerUpper;
      const cwInnerUpper = ShapeUtils.isClockWise(innerUpper)
        ? innerUpper
        : [...innerUpper].reverse();

      builtIslands.push({ outer: ccwOuterUpper, inner: cwInnerUpper });
    }

    if (builtIslands.length > 0) {
      layers.push({ visibleIndex, islands: builtIslands, rgb });
      visibleIndex++;
    }
  }

  // Flatten only the true outermost layer's main island just below its axis base so it stands upright,
  // leaving extra floor thickness for the round bottom pivot basin
  if (layers.length > 0) {
    const outermost = layers[layers.length - 1].islands[0];
    let maxAxisX = -Infinity;
    for (const p of outermost.outer) {
      if (p.y <= 1.0 && p.x > maxAxisX) maxAxisX = p.x;
    }
    if (maxAxisX > -Infinity) {
      const flatX = maxAxisX - 3.0;
      const flatOuter = clipPolygonMaxX(outermost.outer, flatX);
      const innerFloorX =
        layers.length > 1
          ? flatX - bandThicknessMm - BOTTOM_BASIN_DEPTH_MM
          : flatX - bandThicknessMm;
      const flatInner = clipPolygonMaxX(outermost.inner, innerFloorX);
      if (flatOuter.length >= 3 && flatInner.length >= 3) {
        outermost.outer = ShapeUtils.isClockWise(flatOuter) ? flatOuter.reverse() : flatOuter;
        outermost.inner = ShapeUtils.isClockWise(flatInner) ? flatInner : flatInner.reverse();
      }
    }
  }

  // Shape nested top pivot sockets/spikes, sinusoidal bottom basins, and bottom pivot spikes from outermost inward
  if (layers.length > 1) {
    const outerMain = layers[layers.length - 1].islands[0];
    const outerOuterArc = openUpperSeamArc(outerMain.outer);
    const outerInnerInitial = openUpperSeamArc(outerMain.inner);
    const outerTopX = outerInnerInitial[outerInnerInitial.length - 1].x;
    outerMain.inner = shapeTopPivotSpike(
      outerMain.inner,
      outerTopX,
      outerTopX + PIVOT_SHOULDER_LEN_MM,
      true,
    );
    outerMain.inner = addBottomBasin(
      outerMain.inner,
      BOTTOM_BASIN_RADIUS_MM,
      BOTTOM_BASIN_DEPTH_MM,
      outerOuterArc[0].x - bandThicknessMm,
    );

    const outerInnerArc = openUpperSeamArc(outerMain.inner);
    let parentInnerBottomX = outerInnerArc[0].x;
    let parentInnerTopX = outerInnerArc[outerInnerArc.length - 1].x;

    for (let li = layers.length - 2; li >= 0; li--) {
      const main = layers[li].islands[0];
      if (!main || !main.outer.some((p) => p.y === 0)) continue;

      // Top pivot spike: retract/seat outer tip inside parent's inner top with spinning clearance
      const curOuterArc = openUpperSeamArc(main.outer);
      const curOuterTopX = curOuterArc[curOuterArc.length - 1].x;
      const targetOuterTopX = parentInnerTopX + PIVOT_CLEARANCE_MM;
      const topShoulderX = Math.max(targetOuterTopX, curOuterTopX) + PIVOT_SHOULDER_LEN_MM;
      main.outer = shapeTopPivotSpike(main.outer, targetOuterTopX, topShoulderX, false);
      main.inner = shapeTopPivotSpike(
        main.inner,
        targetOuterTopX + bandThicknessMm,
        topShoulderX + bandThicknessMm,
        true,
      );

      // Tighten outermost (gray) top socket to hug the first inner layer's top spike uniformly
      if (li === layers.length - 2) {
        const childOuterArc = openUpperSeamArc(main.outer);
        const childShoulder = childOuterArc[childOuterArc.length - 2];
        outerMain.inner = shapeTopPivotSocket(
          outerMain.inner,
          outerTopX,
          childShoulder.x,
          childShoulder.y + PIVOT_CLEARANCE_MM,
        );
      }

      // Bottom artificial pivot spike: extend outer bottom cone down into parent's round basin
      const targetBottomTipX = parentInnerBottomX - PIVOT_CLEARANCE_MM;
      main.outer = addBottomPivotSpike(main.outer, targetBottomTipX);

      // Carve a round bottom basin into this layer's inner floor if another layer nests inside it
      if (li > 0) {
        const updatedOuterArc = openUpperSeamArc(main.outer);
        main.inner = addBottomBasin(
          main.inner,
          BOTTOM_BASIN_RADIUS_MM,
          BOTTOM_BASIN_DEPTH_MM,
          updatedOuterArc[0].x - bandThicknessMm,
        );
      }

      const nextInnerArc = openUpperSeamArc(main.inner);
      parentInnerBottomX = nextInnerArc[0].x;
      parentInnerTopX = nextInnerArc[nextInnerArc.length - 1].x;
    }
  }

  // Shared vertical offset after rotateZ(-PI/2): minY = -maxX => translate +maxX along Y
  let maxX = -Infinity;
  const shells: PreparedShell[] = [];
  const totalVisible = layers.length;

  for (const layer of layers) {
    const peelOrder = totalVisible - 1 - layer.visibleIndex;
    for (const island of layer.islands) {
      const spec = buildStairSpecForShell(
        island.outer,
        island.inner,
        STAIR_DEPTH_MM * 2.1,
        STAIR_DEPTH_MM,
      );
      const outerSplit = insertXBreakpoints(island.outer, spec.xs);
      const innerSplit = insertXBreakpoints(island.inner, spec.xs);
      for (const p of outerSplit) {
        if (p.x > maxX) maxX = p.x;
      }
      shells.push({
        peelOrder,
        outer: outerSplit,
        inner: innerSplit,
        spec,
        rgb: layer.rgb,
      });
    }
  }

  return { shells, baseOffsetY: maxX > -Infinity ? maxX : 0 };
}

function buildShellBufferGeometry(
  shells: ReadonlyArray<PreparedShell>,
  baseOffsetY: number,
  segments: number,
  frontFace: boolean,
): BufferGeometry {
  const positions: number[] = [];
  const colors: number[] = [];

  for (const shell of shells) {
    revolveProfileStepped(positions, colors, shell.outer, segments, shell.spec, frontFace, shell.rgb);
    revolveProfileStepped(positions, colors, shell.inner, segments, shell.spec, frontFace, shell.rgb);
    addSteppedCutCap(positions, colors, shell.outer, shell.inner, shell.spec, frontFace, shell.rgb);
  }

  const geom = buildColoredGeometry(positions, colors);
  geom.rotateZ(-Math.PI / 2);
  geom.rotateX(Math.PI / 2);
  geom.rotateZ(Math.PI);
  geom.translate(0, 0, baseOffsetY);
  geom.computeVertexNormals();
  return geom;
}

/**
 * Build nested thin-walled half-shells of revolution split along a stair-stepped cut plane,
 * rotated upright into Z-up with the spike pointing `+Z` and a flat base on `z = 0`.
 */
export function buildRevolveShellsGeometry(
  entries: ReadonlyArray<LevelCurveEntry>,
  mmPerUnit = MM_PER_UNIT,
  centerRe = CENTER_RE,
  bandThicknessMm = DEFAULT_BAND_THICKNESS_MM,
  segments = DEFAULT_REVOLVE_SEGMENTS,
  frontFace = false,
  peel = 0,
): BufferGeometry {
  if (entries.length === 0) {
    const empty = new BufferGeometry();
    empty.setAttribute('position', new BufferAttribute(new Float32Array(0), 3));
    return empty;
  }

  const { shells, baseOffsetY } = prepareRevolveShells(entries, mmPerUnit, centerRe, bandThicknessMm);
  const active = peel > 0 ? shells.filter((s) => s.peelOrder >= peel) : shells;
  if (active.length === 0) {
    const empty = new BufferGeometry();
    empty.setAttribute('position', new BufferAttribute(new Float32Array(0), 3));
    return empty;
  }

  return buildShellBufferGeometry(active, baseOffsetY, segments, frontFace);
}

/** Builder for stair-stepped half-split nested revolution shells (`revolve` mode). */
export const revolve3dBuilder = {
  buildObjects(fractal: FractalLevelParams, wireframe: boolean, frontFace = false) {
    const entries = buildFractalStack(fractal);
    if (entries.length === 0) return [];
    const { shells, baseOffsetY } = prepareRevolveShells(
      entries,
      MM_PER_UNIT,
      CENTER_RE,
      DEFAULT_BAND_THICKNESS_MM,
    );

    // Group shells by peelOrder so PrintableScene.setPeel hides/shows layers without rebuilding
    const byOrder = new Map<number, PreparedShell[]>();
    for (const s of shells) {
      const list = byOrder.get(s.peelOrder) ?? [];
      list.push(s);
      byOrder.set(s.peelOrder, list);
    }

    const objects = [];
    for (const [peelOrder, layerShells] of byOrder) {
      const backMesh = createPrintMesh(
        buildShellBufferGeometry(layerShells, baseOffsetY, DEFAULT_REVOLVE_SEGMENTS, false),
        wireframe,
        false,
      );
      backMesh.userData.peelOrder = peelOrder;
      objects.push(backMesh);

      if (frontFace) {
        const frontMesh = createPrintMesh(
          buildShellBufferGeometry(layerShells, baseOffsetY, DEFAULT_REVOLVE_SEGMENTS, true),
          wireframe,
          false,
        );
        frontMesh.userData.peelOrder = peelOrder;
        objects.push(frontMesh);
      }
    }
    return objects;
  },
  buildSTLGeometry(fractal: FractalLevelParams, frontFace = false, peel = 0): STLResult | null {
    const entries = buildFractalStack(fractal);
    if (entries.length === 0) return null;
    const geometry = buildRevolveShellsGeometry(
      entries,
      MM_PER_UNIT,
      CENTER_RE,
      DEFAULT_BAND_THICKNESS_MM,
      DEFAULT_REVOLVE_SEGMENTS,
      frontFace,
      peel,
    );
    if (geometry.getAttribute('position').count === 0) {
      geometry.dispose();
      return null;
    }
    return {
      geometry,
      filenamePrefix: frontFace ? 'mandelbrot-revolve-front' : 'mandelbrot-revolve-back',
      header: 'Mandelbrot Revolution Shells (mm)',
    };
  },
};
