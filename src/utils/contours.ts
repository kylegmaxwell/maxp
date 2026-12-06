import { Color, ShapeUtils, Vector2 } from 'three';
import { largestContour, marchingSquares, type Contour } from '../algorithms/marchingSquares';
import { PRINT_PREVIEW_PALETTE } from '../config';

/**
 * Map a contour `level` to vertical depth units:
 * linear (`1:1`) up to level `5`, then compressed `10:1` above `5` so high levels
 * advance by 1 vertical step per 10 levels (`15 -> 6`, `25 -> 7`, ...).
 */
export function levelToDepth(level: number): number {
  if (level <= 5) return level;
  return 5 + (level - 5) / 10;
}

/**
 * Convert a 2D complex-plane contour (`[re, im]` in `[-2, 2]^2`) at `level`
 * into flat 3D Z-up metric `[x, y, z]` coordinates (in mm) with `x = (re - centerRe) * mmPerUnit`,
 * `y = -im * mmPerUnit`, and `z = baseHeight - levelToDepth(level) * heightScale`.
 */
export function contourToPositions(
  contour: Contour,
  level: number,
  heightScale = 2.0,
  baseHeight = 45,
  mmPerUnit = 50,
  centerRe = -0.5,
): Float32Array {
  const pts = contour.points;
  const out = new Float32Array(pts.length * 3);
  const z = baseHeight - levelToDepth(level) * heightScale;
  for (let i = 0; i < pts.length; i++) {
    const [re, im] = pts[i];
    const j = i * 3;
    out[j] = (re - centerRe) * mmPerUnit;
    out[j + 1] = -im * mmPerUnit;
    out[j + 2] = z;
  }
  return out;
}

/**
 * Compute the display color for a contour at `level` within a stack of `total` levels,
 * highlighting the innermost (`topLevel`) contour in bright cyan.
 */
export function contourLevelColor(
  level: number,
  index: number,
  total: number,
  topLevel: number,
): Color {
  const color = new Color();
  if (index === total - 1 && topLevel > 0) {
    color.setHex(0x00f0ff);
  } else if (level === 0) {
    color.setHex(0x4a5568);
  } else {
    const t = topLevel > 1 ? (level - 1) / Math.max(1, topLevel - 1) : 0;
    color.setHSL(0.58 - 0.1 * t, 0.85, 0.35 + 0.25 * t);
  }
  return color;
}

/** Map a 0-based `layerIndex` (from innermost/deepest outward) to `[r, g, b]` in `PRINT_PREVIEW_PALETTE`. */
export function printPaletteColor(layerIndex: number): [number, number, number] {
  const idx = Math.min(Math.max(0, layerIndex), PRINT_PREVIEW_PALETTE.length - 1);
  const c = new Color(PRINT_PREVIEW_PALETTE[idx]);
  return [c.r, c.g, c.b];
}

/**
 * Iteratively prune duplicate vertices, 180-degree backtracking spikes (`A -> B -> A`),
 * and nearly-collinear midpoints from a closed 2D polygon in mm so Earcut never emits
 * zero-area triangles whose Float32 normal flips upside-down.
 */
export function pruneCollinearPoints(pts: Vector2[]): Vector2[] {
  let out = pts.map((p) => new Vector2(Math.fround(p.x), Math.fround(p.y)));
  let changed = true;
  while (changed && out.length >= 4) {
    changed = false;
    const nextOut: Vector2[] = [];
    const n = out.length;
    for (let i = 0; i < n; i++) {
      const prev = nextOut.length > 0 ? nextOut[nextOut.length - 1] : out[(i - 1 + n) % n];
      const curr = out[i];
      const next = out[(i + 1) % n];

      const ux = prev.x - curr.x;
      const uy = prev.y - curr.y;
      const vx = next.x - curr.x;
      const vy = next.y - curr.y;
      const uLen = Math.hypot(ux, uy);
      const vLen = Math.hypot(vx, vy);

      if (uLen <= 1e-4 || vLen <= 1e-4 || Math.hypot(prev.x - next.x, prev.y - next.y) <= 1e-4) {
        changed = true;
        continue;
      }

      const dot = (ux * vx + uy * vy) / (uLen * vLen);
      const cross = Math.abs(ux * vy - uy * vx) / (uLen * vLen);
      // Drop strictly collinear midpoints (dot < -0.9999, cross < 1e-4)
      if (dot < -0.9999 && cross < 1e-4) {
        changed = true;
        continue;
      }

      nextOut.push(curr);
    }
    if (nextOut.length > 1) {
      const first = nextOut[0];
      const last = nextOut[nextOut.length - 1];
      if (Math.hypot(first.x - last.x, first.y - last.y) <= 1e-3) {
        nextOut.pop();
        changed = true;
      }
    }
    out = nextOut;
  }
  return out;
}

/**
 * Convert a complex-plane contour into cleaned 2D metric `(x, z)` points in mm,
 * pruning duplicate points, collinear midpoints, and 180-degree backtracking hair spikes
 * (`A -> B -> A`) that would create non-manifold edges or zero-area reversed faces.
 */
export function cleanContourPointsMm(
  points: ReadonlyArray<[number, number]>,
  mmPerUnit = 50,
  centerRe = -0.5,
): Vector2[] {
  const out: Vector2[] = [];
  for (let i = 0; i < points.length; i++) {
    const x = (points[i][0] - centerRe) * mmPerUnit;
    const y = points[i][1] * mmPerUnit;
    const prev = out[out.length - 1];
    if (!prev || Math.hypot(x - prev.x, y - prev.y) > 1e-3) {
      out.push(new Vector2(x, y));
    }
  }
  if (out.length > 1) {
    const first = out[0];
    const last = out[out.length - 1];
    if (Math.hypot(first.x - last.x, first.y - last.y) <= 1e-3) {
      out.pop();
    }
  }

  return pruneCollinearPoints(out);
}

/**
 * Expand a closed 2D polygon outward by `offsetMm` using Marching Squares on a scanline
 * Euclidean distance grid (Minkowski dilation by a circle of radius `offsetMm`),
 * guaranteeing a non-self-intersecting outer rim with uniform minimum wall thickness.
 */
export function expandContourOutward(pts: ReadonlyArray<Vector2>, offsetMm: number): Vector2[] {
  if (pts.length < 3 || offsetMm <= 0) return [...pts];

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }

  const pad = offsetMm * 2.5;
  minX -= pad;
  maxX += pad;
  minY -= pad;
  maxY += pad;
  const spanX = maxX - minX;
  const spanY = maxY - minY;

  // Subsample only extremely dense contours (>2000 segments) so sharp spikes are never skipped
  const maxSegs = 2000;
  const step = Math.max(1, Math.floor(pts.length / maxSegs));
  const sub: Vector2[] = [];
  for (let i = 0; i < pts.length; i += step) {
    sub.push(pts[i]);
  }
  const n = sub.length;

  const gridSize = 96;
  const field = new Float32Array(gridSize * gridSize);
  const dxStep = spanX / (gridSize - 1);
  const dyStep = spanY / (gridSize - 1);
  const maxCheckDist = offsetMm * 2.2;

  for (let r = 0; r < gridSize; r++) {
    const y = minY + r * dyStep;
    // Scanline X intersections for fast inside/outside check along row r
    const xInts: number[] = [];
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const yi = sub[i].y;
      const yj = sub[j].y;
      if (yi > y !== yj > y) {
        xInts.push(((sub[j].x - sub[i].x) * (y - yi)) / (yj - yi) + sub[i].x);
      }
    }
    xInts.sort((a, b) => a - b);

    for (let c = 0; c < gridSize; c++) {
      const x = minX + c * dxStep;
      let inside = false;
      for (let k = 0; k < xInts.length; k++) {
        if (x < xInts[k]) break;
        inside = !inside;
      }

      if (inside) {
        field[r * gridSize + c] = offsetMm * 2;
        continue;
      }

      let minD2 = maxCheckDist * maxCheckDist;
      for (let i = 0, j = n - 1; i < n; j = i++) {
        const ax = sub[j].x;
        const ay = sub[j].y;
        const bx = sub[i].x;
        const by = sub[i].y;
        if (
          Math.min(ay, by) - y > maxCheckDist ||
          y - Math.max(ay, by) > maxCheckDist ||
          Math.min(ax, bx) - x > maxCheckDist ||
          x - Math.max(ax, bx) > maxCheckDist
        ) {
          continue;
        }
        const abx = bx - ax;
        const aby = by - ay;
        const len2 = abx * abx + aby * aby;
        const t = len2 > 0 ? Math.min(1, Math.max(0, ((x - ax) * abx + (y - ay) * aby) / len2)) : 0;
        const px = ax + t * abx;
        const py = ay + t * aby;
        const d2 = (x - px) ** 2 + (y - py) ** 2;
        if (d2 < minD2) minD2 = d2;
      }

      field[r * gridSize + c] = offsetMm * 2 - Math.sqrt(minD2);
    }
  }

  const raw = marchingSquares(field, gridSize, gridSize, offsetMm);
  const best = largestContour(raw);
  if (!best || best.points.length < 3) return [...pts];

  const out: Vector2[] = pruneCollinearPoints(
    best.points.map(
      ([nx, ny]) => new Vector2(minX + ((nx + 2) / 4) * spanX, minY + ((ny + 2) / 4) * spanY),
    ),
  );
  return ShapeUtils.isClockWise(out) ? out.reverse() : out;
}

/** Ray-casting point-in-polygon test for a 2D `Vector2`. */
export function pointInPoly(pt: Vector2, poly: ReadonlyArray<Vector2>): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    if (yi > pt.y !== yj > pt.y && pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/** Clean and area-filter all contour islands for each level entry into metric 2D polygons. */
export function extractCleanLevelIslands(
  entries: ReadonlyArray<{ contour: Contour; islands?: Contour[] }>,
  mmPerUnit: number,
  centerRe: number,
  minAreaMm2 = 0.25,
): Vector2[][][] {
  return entries.map((e) => {
    const srcIslands = e.islands && e.islands.length > 0 ? e.islands : [e.contour];
    return srcIslands
      .map((c) => cleanContourPointsMm(c.points, mmPerUnit, centerRe))
      .filter((pts) => pts.length >= 3 && Math.abs(ShapeUtils.area(pts)) >= minAreaMm2);
  });
}

/** Append a single flat-colored triangle to `positions` and `colors` buffers. */
export function pushTri(
  positions: number[],
  colors: number[],
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  cx: number,
  cy: number,
  cz: number,
  r: number,
  g: number,
  b: number,
): void {
  positions.push(ax, ay, az, bx, by, bz, cx, cy, cz);
  colors.push(r, g, b, r, g, b, r, g, b);
}

/**
 * Triangulate a horizontal 2D polygon `outer` with optional `holes` at height `z`
 * and append the Z-up cap triangles to `positions` and `colors`.
 */
export function addCap(
  positions: number[],
  colors: number[],
  outer: Vector2[],
  holes: Vector2[][],
  z: number,
  rgb: [number, number, number],
  flip: boolean,
): void {
  if (outer.length < 3) return;
  const ccwOuter = ShapeUtils.isClockWise(outer) ? [...outer].reverse() : outer;
  const cwHoles = holes.map((h) => (ShapeUtils.isClockWise(h) ? h : [...h].reverse()));
  const allPts = ccwOuter.concat(...cwHoles);
  const earcutOuter = ccwOuter.map((p) => new Vector2(-p.x, -p.y));
  const earcutHoles = cwHoles.map((h) => h.map((p) => new Vector2(-p.x, -p.y)));
  const tris = ShapeUtils.triangulateShape(earcutOuter, earcutHoles);
  const area2 = (i0: number, i1: number, i2: number): number => {
    const p0 = allPts[i0];
    const p1 = allPts[i1];
    const p2 = allPts[i2];
    return (p1.x - p0.x) * (p2.y - p0.y) - (p1.y - p0.y) * (p2.x - p0.x);
  };

  // Unfold any degenerate/reflex sliver ear (area2 <= 0) by flipping its shared diagonal
  // with the adjacent triangle in the quad, preserving 100% manifold boundary half-edges.
  for (let pass = 0; pass < 3; pass++) {
    let fixed = false;
    for (let i = 0; i < tris.length; i++) {
      const t = tris[i];
      if (area2(t[0], t[1], t[2]) > 1e-7) continue;

      for (let e = 0; e < 3; e++) {
        const ia = t[(e + 2) % 3];
        const ib = t[e];
        const ic = t[(e + 1) % 3];
        let found = false;
        for (let j = 0; j < tris.length; j++) {
          if (j === i) continue;
          const nTri = tris[j];
          for (let ne = 0; ne < 3; ne++) {
            if (nTri[ne] === ia && nTri[(ne + 1) % 3] === ic) {
              const id = nTri[(ne + 2) % 3];
              if (area2(ia, ib, id) > 1e-7 && area2(ib, ic, id) > 1e-7) {
                tris[i] = [ia, ib, id];
                tris[j] = [ib, ic, id];
                fixed = true;
                found = true;
              }
              break;
            }
          }
          if (found) break;
        }
        if (found) break;
      }
    }
    if (!fixed) break;
  }
  const [r, g, b] = rgb;
  for (const [ia, ib, ic] of tris) {
    const va = allPts[ia];
    const vb = allPts[ib];
    const vc = allPts[ic];
    if (flip) {
      pushTri(positions, colors, va.x, -va.y, z, vc.x, -vc.y, z, vb.x, -vb.y, z, r, g, b);
    } else {
      pushTri(positions, colors, va.x, -va.y, z, vb.x, -vb.y, z, vc.x, -vc.y, z, r, g, b);
    }
  }
}

/** Extrude a closed 2D polygon `pts` into vertical Z-up wall quads between `zTop` and `zBot`. */
export function addWall(
  positions: number[],
  colors: number[],
  pts: ReadonlyArray<Vector2>,
  zTop: number,
  zBot: number,
  rgb: [number, number, number],
  flip = false,
): void {
  const n = pts.length;
  const [r, g, b] = rgb;
  for (let i = 0; i < n; i++) {
    const p0 = pts[i];
    const p1 = pts[(i + 1) % n];
    if (flip) {
      pushTri(positions, colors, p0.x, -p0.y, zTop, p1.x, -p1.y, zBot, p1.x, -p1.y, zTop, r, g, b);
      pushTri(positions, colors, p0.x, -p0.y, zTop, p0.x, -p0.y, zBot, p1.x, -p1.y, zBot, r, g, b);
    } else {
      pushTri(positions, colors, p0.x, -p0.y, zTop, p1.x, -p1.y, zTop, p1.x, -p1.y, zBot, r, g, b);
      pushTri(positions, colors, p0.x, -p0.y, zTop, p1.x, -p1.y, zBot, p0.x, -p0.y, zBot, r, g, b);
    }
  }
}
