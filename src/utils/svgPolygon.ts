import { svgPathProperties } from 'svg-path-properties';

export type Point2D = [number, number];

export interface SvgPolygonOptions {
  /** Target width (or max dimension) in mm after scaling. Omit to keep raw SVG units. */
  targetSizeMm?: number;
  /** Approximate arc-length spacing between samples in output mm (default `0.35`). */
  stepMm?: number;
  /** Center the bounding box around `(0, 0)` (default `true`). */
  center?: boolean;
  /** Flip SVG Y-down coordinates to +Y-up (default `true`). */
  flipY?: boolean;
}

/**
 * Sample an SVG `<path d="...">` string into closed 2D `[x, y]` polygon rings
 * suitable for `manifold-3d` `CrossSection`. Disjoint subpaths (`M`/`m` jumps)
 * are returned as separate rings so cutouts/holes work with `FillRule.EvenOdd`.
 */
export function svgPathToPolygons(d: string, options: SvgPolygonOptions = {}): Point2D[][] {
  const { targetSizeMm, stepMm = 0.35, center = true, flipY = true } = options;
  const props = new svgPathProperties(d);
  const parts = props.getParts();
  if (parts.length === 0) return [];

  // Group contiguous parts into subpaths by detecting start/end discontinuities
  const subpaths: Array<typeof parts> = [];
  let current: typeof parts = [];
  for (const part of parts) {
    if (current.length > 0) {
      const prevEnd = current[current.length - 1].end;
      if (Math.hypot(part.start.x - prevEnd.x, part.start.y - prevEnd.y) > 1e-3) {
        subpaths.push(current);
        current = [];
      }
    }
    current.push(part);
    if (part.details[0] === 'Z') {
      subpaths.push(current);
      current = [];
    }
  }
  if (current.length > 0) subpaths.push(current);

  // First pass: sample in raw SVG units using an estimated scale
  const totalLen = props.getTotalLength();
  if (totalLen <= 0) return [];

  const rawRings: Point2D[][] = [];
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  // Estimate raw step size; refine if targetSizeMm is provided
  const roughSamples = Math.max(32, Math.min(2048, Math.ceil(totalLen / Math.max(0.05, stepMm))));
  const roughStep = totalLen / roughSamples;

  for (const sub of subpaths) {
    const subLen = sub.reduce((acc, p) => acc + p.length, 0);
    if (subLen <= 1e-6) continue;
    const count = Math.max(8, Math.ceil(subLen / roughStep));
    const ring: Point2D[] = [];

    for (const part of sub) {
      const partSamples = Math.max(1, Math.round((part.length / subLen) * count));
      // Straight segments ('L', 'H', 'V', 'Z') only need their endpoint
      const isLinear =
        part.details[0] === 'L' ||
        part.details[0] === 'H' ||
        part.details[0] === 'V' ||
        part.details[0] === 'Z';
      const steps = isLinear ? 1 : partSamples;
      for (let s = 0; s < steps; s++) {
        const pt = part.getPointAtLength((s / steps) * part.length);
        const y = flipY ? -pt.y : pt.y;
        ring.push([pt.x, y]);
        if (pt.x < minX) minX = pt.x;
        if (pt.x > maxX) maxX = pt.x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }

    if (ring.length >= 3) {
      const first = ring[0];
      const last = ring[ring.length - 1];
      if (Math.hypot(first[0] - last[0], first[1] - last[1]) <= 1e-4) {
        ring.pop();
      }
    }
    if (ring.length >= 3) {
      rawRings.push(ring);
    }
  }

  if (rawRings.length === 0) return [];

  const spanX = maxX - minX;
  const spanY = maxY - minY;
  const maxSpan = Math.max(spanX, spanY);
  const scale = targetSizeMm && maxSpan > 0 ? targetSizeMm / maxSpan : 1;
  const cx = center ? (minX + maxX) / 2 : 0;
  const cy = center ? (minY + maxY) / 2 : 0;

  return rawRings.map((ring) =>
    ring.map(([x, y]) => [(x - cx) * scale, (y - cy) * scale] as Point2D),
  );
}
