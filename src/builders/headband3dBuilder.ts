import type { CrossSection, Manifold, ManifoldToplevel } from 'manifold-3d';
import type { BufferGeometry, Object3D } from 'three';
import { getLoadedManifold, manifoldToBufferGeometry } from '../utils/manifold';
import type { STLResult } from '../utils/stl';
import { createPrintMesh } from '../views/printableScene';

export type Point2D = [number, number];

export interface HeadbandBaseParams {
  headbandWidthMm: number;
  bandThicknessMm: number;
  bandHeightMm: number;
  clearanceMm: number;
  comfortTeeth: boolean;
  assembled: boolean;
}

export interface HeadbandExampleParams extends HeadbandBaseParams {
  topperHeightMm: number;
  springHeightMm: number;
  springLengthMm: number;
  badgeRadiusMm: number;
}

/** Shared single-print preview colors. */
export const HEADBAND_COLOR = 0xe11d48;
export const TOPPER_COLOR = 0xf43f5e;

/** Rounded dovetail / lobed interlock dimensions (mm, in crown-local coordinates). */
export const SOCKET_HALF_NECK_MM = 9.5;
export const SOCKET_HALF_LOBE_MM = 14.0;
export const SOCKET_DEPTH_MM = 5.8;
export const SOCKET_LOBE_R_MM = 1.8;
/** Vertical straight throat length before the lobe flares out (solid shoulder lip >= 2.2mm thick). */
export const SOCKET_THROAT_MM = 2.2;
/** Extra taper on the outie plug from z = 0 (wide rear wedge end) to z = bandHeightMm (narrow front entry). */
export const WEDGE_TAPER_TOTAL_MM = 0.35;

/** Default Z-spring tuning constants. */
export const DEFAULT_SPRING_WIDTH_MM = 1.35;
export const DEFAULT_SPRING_SWING_MM = 11.0;
export const DEFAULT_SPRING_SEGMENTS = 5;
export const DEFAULT_SPRING_TURN_RADIUS_MM = 1.6;
export const DEFAULT_JOINT_FILLET_MM = 0.7;

/**
 * Sample an open or closed polyline smoothly using Catmull-Rom interpolation.
 */
export function sampleCatmullRom(
  pts: ReadonlyArray<Point2D>,
  segsPerSpan = 10,
  closed = false,
): Point2D[] {
  if (pts.length < 2) return pts.slice();
  const n = pts.length;
  const spanCount = closed ? n : n - 1;
  const out: Point2D[] = [];
  for (let i = 0; i < spanCount; i++) {
    const p0 = closed ? pts[(i - 1 + n) % n] : pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[(i + 1) % n];
    const p3 = closed ? pts[(i + 2) % n] : pts[Math.min(n - 1, i + 2)];
    const steps = !closed && i === spanCount - 1 ? segsPerSpan + 1 : segsPerSpan;
    for (let s = 0; s < steps; s++) {
      const t = s / segsPerSpan;
      const t2 = t * t;
      const t3 = t2 * t;
      const x =
        0.5 *
        (2 * p1[0] +
          (-p0[0] + p2[0]) * t +
          (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 +
          (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3);
      const y =
        0.5 *
        (2 * p1[1] +
          (-p0[1] + p2[1]) * t +
          (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 +
          (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3);
      out.push([x, y]);
    }
  }
  return out;
}

/**
 * Round every interior corner of an open polyline with an exact tangent circular
 * arc of radius `radius`, keeping straight segments 100% straight.
 */
export function roundPolylineCorners(
  pts: ReadonlyArray<Point2D>,
  radius: number,
  arcSteps = 8,
): Point2D[] {
  if (pts.length <= 2 || radius <= 0) return pts.slice();
  const out: Point2D[] = [pts[0]];

  for (let i = 1; i < pts.length - 1; i++) {
    const pPrev = pts[i - 1];
    const pCurr = pts[i];
    const pNext = pts[i + 1];

    const v1x = pPrev[0] - pCurr[0];
    const v1y = pPrev[1] - pCurr[1];
    const v2x = pNext[0] - pCurr[0];
    const v2y = pNext[1] - pCurr[1];
    const len1 = Math.hypot(v1x, v1y);
    const len2 = Math.hypot(v2x, v2y);
    if (len1 < 1e-4 || len2 < 1e-4) {
      out.push(pCurr);
      continue;
    }

    const u1x = v1x / len1;
    const u1y = v1y / len1;
    const u2x = v2x / len2;
    const u2y = v2y / len2;

    const dot = Math.max(-1, Math.min(1, u1x * u2x + u1y * u2y));
    const angle = Math.acos(dot);
    if (angle < 1e-3 || Math.PI - angle < 1e-3) {
      out.push(pCurr);
      continue;
    }

    const tanHalf = Math.tan(angle / 2);
    const maxTrim = 0.45 * Math.min(len1, len2);
    const trim = Math.min(radius / tanHalf, maxTrim);
    const effR = trim * tanHalf;

    const t1: Point2D = [pCurr[0] + u1x * trim, pCurr[1] + u1y * trim];
    const t2: Point2D = [pCurr[0] + u2x * trim, pCurr[1] + u2y * trim];

    let bx = u1x + u2x;
    let by = u1y + u2y;
    const bLen = Math.hypot(bx, by) || 1;
    bx /= bLen;
    by /= bLen;
    const centerDist = effR / Math.sin(angle / 2);
    const cx = pCurr[0] + bx * centerDist;
    const cy = pCurr[1] + by * centerDist;

    const a1 = Math.atan2(t1[1] - cy, t1[0] - cx);
    let a2 = Math.atan2(t2[1] - cy, t2[0] - cx);
    let delta = a2 - a1;
    while (delta <= -Math.PI) delta += 2 * Math.PI;
    while (delta > Math.PI) delta -= 2 * Math.PI;
    a2 = a1 + delta;

    for (let s = 0; s <= arcSteps; s++) {
      const a = a1 + (delta * s) / arcSteps;
      out.push([cx + Math.cos(a) * effR, cy + Math.sin(a) * effR]);
    }
  }

  out.push(pts[pts.length - 1]);
  return out;
}

/**
 * Convert an open polyline into a single closed thick ribbon polygon with
 * rounded semicircular endcaps.
 */
export function polylineToRibbon(
  pts: ReadonlyArray<Point2D>,
  halfWidth: number,
  capSegs = 8,
): Point2D[] {
  if (pts.length < 2) return [];
  const left: Point2D[] = [];
  const right: Point2D[] = [];

  for (let i = 0; i < pts.length; i++) {
    const prev = pts[Math.max(0, i - 1)];
    const next = pts[Math.min(pts.length - 1, i + 1)];
    let dx = next[0] - prev[0];
    let dy = next[1] - prev[1];
    const len = Math.hypot(dx, dy) || 1;
    dx /= len;
    dy /= len;
    const nx = -dy;
    const ny = dx;
    left.push([pts[i][0] + nx * halfWidth, pts[i][1] + ny * halfWidth]);
    right.push([pts[i][0] - nx * halfWidth, pts[i][1] - ny * halfWidth]);
  }

  const poly: Point2D[] = [...left];

  const last = pts[pts.length - 1];
  const lPrev = pts[pts.length - 2];
  const endAngle = Math.atan2(last[1] - lPrev[1], last[0] - lPrev[0]);
  for (let k = 1; k < capSegs; k++) {
    const a = endAngle + Math.PI / 2 - (Math.PI * k) / capSegs;
    poly.push([last[0] + Math.cos(a) * halfWidth, last[1] + Math.sin(a) * halfWidth]);
  }

  for (let i = right.length - 1; i >= 0; i--) {
    poly.push(right[i]);
  }

  const first = pts[0];
  const fNext = pts[1];
  const startAngle = Math.atan2(first[1] - fNext[1], first[0] - fNext[0]);
  for (let k = 1; k < capSegs; k++) {
    const a = startAngle + Math.PI / 2 - (Math.PI * k) / capSegs;
    poly.push([first[0] + Math.cos(a) * halfWidth, first[1] + Math.sin(a) * halfWidth]);
  }

  return poly;
}

/**
 * Convert a closed loop polyline into two clean concentric rings (`[outerCCW, innerCW]`).
 */
export function closedLoopToRings(pts: ReadonlyArray<Point2D>, halfWidth: number): Point2D[][] {
  const n = pts.length;
  if (n < 3) return [];
  let area2 = 0;
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    area2 += a[0] * b[1] - b[0] * a[1];
  }
  const ccw = area2 >= 0 ? pts : [...pts].reverse();

  const outer: Point2D[] = [];
  const inner: Point2D[] = [];
  for (let i = 0; i < n; i++) {
    const prev = ccw[(i - 1 + n) % n];
    const next = ccw[(i + 1) % n];
    let dx = next[0] - prev[0];
    let dy = next[1] - prev[1];
    const len = Math.hypot(dx, dy) || 1;
    dx /= len;
    dy /= len;
    const ox = dy;
    const oy = -dx;
    outer.push([ccw[i][0] + ox * halfWidth, ccw[i][1] + oy * halfWidth]);
    inner.push([ccw[i][0] - ox * halfWidth, ccw[i][1] - oy * halfWidth]);
  }
  inner.reverse();
  return [outer, inner];
}

/** Find the closest ray-polygon intersection `origin + t * dir` (`t > 0`). */
export function raycastPolygons(
  origin: Point2D,
  dir: Point2D,
  polygons: ReadonlyArray<ReadonlyArray<Point2D>>,
): Point2D | null {
  let bestT = Infinity;
  for (const ring of polygons) {
    const n = ring.length;
    for (let i = 0; i < n; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % n];
      const ex = b[0] - a[0];
      const ey = b[1] - a[1];
      const denom = dir[0] * ey - dir[1] * ex;
      if (Math.abs(denom) < 1e-9) continue;
      const ox = a[0] - origin[0];
      const oy = a[1] - origin[1];
      const t = (ox * ey - oy * ex) / denom;
      const u = (ox * dir[1] - oy * dir[0]) / denom;
      if (t > 0 && u >= 0 && u <= 1 && t < bestT) {
        bestT = t;
      }
    }
  }
  if (!Number.isFinite(bestT)) return null;
  return [origin[0] + dir[0] * bestT, origin[1] + dir[1] * bestT];
}

/**
 * Rounded-lobe crown dovetail profile (local coords: `y = 0` is the crown mating plane,
 * `y < 0` extends into the headband boss). Exact tangent T-core + 2 side lobes + 3 crown bumps.
 */
export function buildLobedDovetailCrossSection(
  wasm: ManifoldToplevel,
  deltaOffset = 0,
): CrossSection {
  const { CrossSection } = wasm;
  const lobeCenterX = SOCKET_HALF_LOBE_MM - SOCKET_LOBE_R_MM;
  const core = new CrossSection(
    [
      [
        [-SOCKET_HALF_NECK_MM, 0.4],
        [SOCKET_HALF_NECK_MM, 0.4],
        [SOCKET_HALF_NECK_MM, -SOCKET_THROAT_MM],
        [lobeCenterX, -SOCKET_THROAT_MM],
        [lobeCenterX, -SOCKET_DEPTH_MM],
        [-lobeCenterX, -SOCKET_DEPTH_MM],
        [-lobeCenterX, -SOCKET_THROAT_MM],
        [-SOCKET_HALF_NECK_MM, -SOCKET_THROAT_MM],
      ],
    ],
    'NonZero',
  );
  const lobeY = -SOCKET_DEPTH_MM + SOCKET_LOBE_R_MM;
  const leftLobe = CrossSection.circle(SOCKET_LOBE_R_MM, 24).translate([-lobeCenterX, lobeY]);
  const rightLobe = CrossSection.circle(SOCKET_LOBE_R_MM, 24).translate([lobeCenterX, lobeY]);
  let profile = core.add(leftLobe);
  core.delete();
  leftLobe.delete();
  const withRight = profile.add(rightLobe);
  profile.delete();
  rightLobe.delete();
  profile = withRight;

  // 3 symmetrical circular crown bumps along the bottom edge
  const crownBumps: ReadonlyArray<[number, number, number]> = [
    [-5.6, -SOCKET_DEPTH_MM + 0.5, 1.5],
    [0, -SOCKET_DEPTH_MM + 0.1, 1.75],
    [5.6, -SOCKET_DEPTH_MM + 0.5, 1.5],
  ];
  for (const [bx, by, br] of crownBumps) {
    const bump = CrossSection.circle(br, 24).translate([bx, by]);
    const next = profile.add(bump);
    bump.delete();
    profile.delete();
    profile = next;
  }

  const filletedExp = profile.offset(0.35, 'Round', 1.0, 16);
  profile.delete();
  const filletedRaw = filletedExp.offset(-0.35, 'Round', 1.0, 16);
  filletedExp.delete();
  const clean = filletedRaw.simplify(0.01);
  filletedRaw.delete();

  if (Math.abs(deltaOffset) < 1e-4) {
    return clean;
  }
  const adjustedRaw = clean.offset(deltaOffset, 'Round', 1.0, 20);
  clean.delete();
  const adjusted = adjustedRaw.simplify(0.01);
  adjustedRaw.delete();
  return adjusted;
}

/**
 * Build the flat-bottom saddle bar sitting flush on the crown mating plane (`y >= 0`)
 * and strictly inside the dovetail neck width (`±SOCKET_HALF_NECK_MM`), with zero
 * overflow bumps below `y = 0` or past the sides of the mechanism top.
 */
export function buildTopperSaddleCrossSection(wasm: ManifoldToplevel): CrossSection {
  const halfW = SOCKET_HALF_NECK_MM;
  const saddleH = 2.8;
  const chamfer = 0.5;
  return new wasm.CrossSection(
    [
      [
        [-halfW, 0],
        [halfW, 0],
        [halfW, saddleH - chamfer],
        [halfW - chamfer, saddleH],
        [-halfW + chamfer, saddleH],
        [-halfW, saddleH - chamfer],
      ],
    ],
    'NonZero',
  );
}

/**
 * Build the continuously tapered outie dovetail plug (wide at `z = 0`, narrow at `z = bandH`).
 * Zero stair steps and zero overhang going up in Z.
 */
export function buildTaperedDovetailPlug(
  wasm: ManifoldToplevel,
  bandHeightMm: number,
  clearanceMm: number,
): { plugSolid: Manifold; plugBase2D: CrossSection } {
  const plugBase2D = buildLobedDovetailCrossSection(
    wasm,
    -clearanceMm / 2 + WEDGE_TAPER_TOTAL_MM / 2,
  );
  const pb = plugBase2D.bounds();
  const plugCenterY = (pb.min[1] + pb.max[1]) / 2;
  const plugW = Math.max(1, pb.max[0] - pb.min[0]);
  const plugH = Math.max(1, pb.max[1] - pb.min[1]);
  const scaleX = Math.max(0.9, (plugW - 2 * WEDGE_TAPER_TOTAL_MM) / plugW);
  const scaleY = Math.max(0.9, (plugH - WEDGE_TAPER_TOTAL_MM) / plugH);

  const plugCentered = plugBase2D.translate([0, -plugCenterY]);
  const plugSolid = plugCentered
    .extrude(bandHeightMm, 0, 0, [scaleX, scaleY])
    .translate([0, plugCenterY, 0]);
  plugCentered.delete();

  return { plugSolid, plugBase2D };
}

/** Build the full wrap-around headband arc with rounded ear-tip flares and crown dovetail socket. */
export function buildHeadbandBaseCrossSection(
  wasm: ManifoldToplevel,
  params: HeadbandBaseParams,
): { cross: CrossSection; crownY: number } {
  const { CrossSection } = wasm;
  const innerRx = params.headbandWidthMm / 2;
  const innerRy = innerRx * 1.04;
  const outerRx = innerRx + params.bandThicknessMm;
  const outerRy = innerRy + params.bandThicknessMm;

  const startDeg = -38;
  const endDeg = 218;
  const steps = 112;
  const centerLine: Point2D[] = [];
  for (let i = 0; i <= steps; i++) {
    const deg = startDeg + ((endDeg - startDeg) * i) / steps;
    const rad = (deg * Math.PI) / 180;
    const cx = Math.cos(rad) * ((innerRx + outerRx) / 2);
    const cy = Math.sin(rad) * ((innerRy + outerRy) / 2);
    centerLine.push([cx, cy]);
  }

  const bandPoly = polylineToRibbon(centerLine, params.bandThicknessMm / 2, 10);
  let cross = new CrossSection([bandPoly], 'NonZero');

  // Subtle rounded ear-tip flares
  const tipR = params.bandThicknessMm * 0.85;
  for (const tip of [centerLine[0], centerLine[centerLine.length - 1]]) {
    const flare = CrossSection.circle(tipR, 20).translate([tip[0], tip[1]]);
    const next = cross.add(flare);
    flare.delete();
    cross.delete();
    cross = next;
  }

  // Rounded inner comfort teeth along the sides (smooth under the crown socket)
  if (params.comfortTeeth) {
    const toothR = 1.45;
    for (let deg = -16; deg <= 196; deg += 15) {
      if (deg > 72 && deg < 108) continue;
      const rad = (deg * Math.PI) / 180;
      const tx = Math.cos(rad) * (innerRx + 0.3);
      const ty = Math.sin(rad) * (innerRy + 0.3);
      const tooth = CrossSection.circle(toothR, 14).translate([tx, ty]);
      const next = cross.add(tooth);
      tooth.delete();
      cross.delete();
      cross = next;
    }
  }

  // Crown socket boss sitting cleanly ON TOP of the outer headband arc
  const crownBaseY = outerRy - 1.2;
  const bossH = SOCKET_DEPTH_MM + 2.6;
  const bossHalfW = SOCKET_HALF_LOBE_MM + 4.6;
  const bossRect = new CrossSection(
    [
      [
        [-bossHalfW, crownBaseY - 1.0],
        [bossHalfW, crownBaseY - 1.0],
        [bossHalfW, crownBaseY + bossH],
        [-bossHalfW, crownBaseY + bossH],
      ],
    ],
    'NonZero',
  );
  const bossShrunk = bossRect.offset(-1.4, 'Round', 1.0, 16);
  bossRect.delete();
  const bossSmooth = bossShrunk.offset(1.4, 'Round', 1.0, 16);
  bossShrunk.delete();

  const withBossRaw = cross.add(bossSmooth);
  cross.delete();
  bossSmooth.delete();

  const blendExp = withBossRaw.offset(2.4, 'Round', 1.0, 20);
  withBossRaw.delete();
  const blendedRaw = blendExp.offset(-2.4, 'Round', 1.0, 20);
  blendExp.delete();
  const blended = blendedRaw.simplify(0.01);
  blendedRaw.delete();
  cross = blended;

  // Cut the innie rounded-dovetail socket open from the top face
  const crownY = crownBaseY + bossH;
  const socketCut = buildLobedDovetailCrossSection(wasm, params.clearanceMm / 2).translate([
    0,
    crownY,
  ]);
  const withSocketRaw = cross.subtract(socketCut);
  cross.delete();
  socketCut.delete();
  const withSocket = withSocketRaw.simplify(0.01);
  withSocketRaw.delete();

  return { cross: withSocket, crownY };
}

export interface ZSpringOptions {
  widthMm?: number;
  segments?: number;
  turnRadiusMm?: number;
  embedMm?: number;
  rootClearMm?: number;
}

/**
 * Build an un-skewed full-segment Z-spring connecting `botSurf` to `topSurf` along unit axis `u`.
 */
export function buildFullSegmentZSpring(
  wasm: ManifoldToplevel,
  botSurf: Point2D,
  topSurf: Point2D,
  u: Point2D,
  fullW: number,
  flipSign: 1 | -1,
  options: ZSpringOptions = {},
): CrossSection {
  const {
    widthMm = DEFAULT_SPRING_WIDTH_MM,
    segments = DEFAULT_SPRING_SEGMENTS,
    turnRadiusMm = DEFAULT_SPRING_TURN_RADIUS_MM,
    embedMm = 1.0,
    rootClearMm = 2.0,
  } = options;

  const px = -u[1];
  const py = u[0];

  const axialTotal = (topSurf[0] - botSurf[0]) * u[0] + (topSurf[1] - botSurf[1]) * u[1];
  const zHeight = Math.max(8, axialTotal - 2 * rootClearMm);

  const pEmbedBot: Point2D = [botSurf[0] - u[0] * embedMm, botSurf[1] - u[1] * embedMm];
  const pEmbedTop: Point2D = [topSurf[0] + u[0] * embedMm, topSurf[1] + u[1] * embedMm];

  const railPoint = (r: number, s: number): Point2D => [
    botSurf[0] + u[0] * (rootClearMm + s) + px * r,
    botSurf[1] + u[1] * (rootClearMm + s) + py * r,
  ];

  const controlPts: Point2D[] = [pEmbedBot];
  for (let k = 0; k <= segments; k++) {
    const r = k % 2 === 0 ? 0 : flipSign * fullW;
    const s = (zHeight * k) / segments;
    controlPts.push(railPoint(r, s));
  }
  controlPts.push(pEmbedTop);

  const rounded = roundPolylineCorners(controlPts, turnRadiusMm, 10);
  const poly = polylineToRibbon(rounded, widthMm / 2, 8);
  return new wasm.CrossSection([poly], 'NonZero').simplify(0.03);
}

export interface TopperBuildResult {
  topperSolid: Manifold;
  topperFootprint: CrossSection;
  topperInlay?: CrossSection;
}

export interface ComposedHeadbandResult {
  headbandPart: Manifold;
  topperPart: Manifold;
  headbandCross: CrossSection;
  topperCross: CrossSection;
  topperInlayCross?: CrossSection;
}

/**
 * Combine the reusable headband base with any custom topper builder, handling
 * single-plate nesting (`assembled: false`), crown assembly (`assembled: true`),
 * and XY centering on `z = 0`.
 */
export function composeModularHeadband(
  wasm: ManifoldToplevel,
  params: HeadbandBaseParams,
  buildTopper: (wasm: ManifoldToplevel) => TopperBuildResult,
  nestOffsetY = -14,
): ComposedHeadbandResult {
  const bandH = Math.max(4, params.bandHeightMm);
  const { cross: bandCrossRaw, crownY } = buildHeadbandBaseCrossSection(wasm, params);
  const headbandRawSolid = bandCrossRaw.extrude(bandH);

  const { topperSolid: topperRawSolid, topperFootprint, topperInlay } = buildTopper(wasm);

  let topperDx = 0;
  let topperDy = 0;
  if (params.assembled) {
    topperDy = crownY;
  } else {
    const tBounds = topperFootprint.bounds();
    const bBounds = bandCrossRaw.bounds();
    const tCx = (tBounds.min[0] + tBounds.max[0]) / 2;
    const tCy = (tBounds.min[1] + tBounds.max[1]) / 2;
    const bCy = (bBounds.min[1] + bBounds.max[1]) / 2;
    topperDx = -tCx;
    topperDy = bCy - tCy + nestOffsetY;
  }

  const placedTopperSolid = topperRawSolid.translate([topperDx, topperDy, 0]);
  const placedTopperCross = topperFootprint.translate([topperDx, topperDy]);
  const placedTopperInlay = topperInlay ? topperInlay.translate([topperDx, topperDy]) : undefined;
  topperRawSolid.delete();
  topperFootprint.delete();
  topperInlay?.delete();

  const bandBounds = bandCrossRaw.bounds();
  const topBounds = placedTopperCross.bounds();
  const cx = (Math.min(bandBounds.min[0], topBounds.min[0]) + Math.max(bandBounds.max[0], topBounds.max[0])) / 2;
  const cy = (Math.min(bandBounds.min[1], topBounds.min[1]) + Math.max(bandBounds.max[1], topBounds.max[1])) / 2;

  const headbandPart = headbandRawSolid.translate([-cx, -cy, 0]);
  const topperPart = placedTopperSolid.translate([-cx, -cy, 0]);
  const headbandCross = bandCrossRaw.translate([-cx, -cy]);
  const topperCross = placedTopperCross.translate([-cx, -cy]);
  const topperInlayCross = placedTopperInlay ? placedTopperInlay.translate([-cx, -cy]) : undefined;

  headbandRawSolid.delete();
  placedTopperSolid.delete();
  bandCrossRaw.delete();
  placedTopperCross.delete();
  placedTopperInlay?.delete();

  return { headbandPart, topperPart, headbandCross, topperCross, topperInlayCross };
}

/** Draw the 2D top-down preview directly from Manifold CrossSections. */
export function drawHeadbandPreview2D(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  label: string,
  assembled: boolean,
  clearanceMm: number,
  build: (wasm: ManifoldToplevel) => ComposedHeadbandResult,
): void {
  ctx.fillStyle = '#0f1115';
  ctx.fillRect(0, 0, width, height);

  const wasm = getLoadedManifold();
  if (!wasm) return;

  const { headbandPart, topperPart, headbandCross, topperCross, topperInlayCross } = build(wasm);
  headbandPart.delete();
  topperPart.delete();

  const bb = headbandCross.bounds();
  const tb = topperCross.bounds();
  const modelW = Math.max(1, Math.max(bb.max[0], tb.max[0]) - Math.min(bb.min[0], tb.min[0]));
  const modelH = Math.max(1, Math.max(bb.max[1], tb.max[1]) - Math.min(bb.min[1], tb.min[1]));
  const pxPerMm = Math.min(width / modelW, height / modelH) * 0.86;
  const cx = width / 2;
  const cy = height / 2 - 6;

  const fillPolygons = (polys: Point2D[][], fillStyle: string): void => {
    ctx.fillStyle = fillStyle;
    ctx.beginPath();
    for (const ring of polys) {
      for (let i = 0; i < ring.length; i++) {
        const px = cx + ring[i][0] * pxPerMm;
        const py = cy - ring[i][1] * pxPerMm;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
    }
    ctx.fill('nonzero');
  };

  fillPolygons(headbandCross.toPolygons(), '#be123c');
  fillPolygons(topperCross.toPolygons(), '#e11d48');
  if (topperInlayCross) fillPolygons(topperInlayCross.toPolygons(), '#fda4af');

  headbandCross.delete();
  topperCross.delete();
  topperInlayCross?.delete();

  ctx.fillStyle = 'rgba(255, 255, 255, 0.78)';
  ctx.font = '12px monospace';
  ctx.fillText(
    `${label} (${assembled ? 'Assembled' : 'Single Plate'}): ${modelW.toFixed(0)} x ${modelH.toFixed(0)} mm | Clearance: ${clearanceMm.toFixed(2)} mm`,
    14,
    height - 14,
  );
}

/**
 * Built-in example topper: 1 centered full-segment Z-spring + a simple daisy flower
 * (8 oval petals + raised center button).
 */
function buildSingleSpringDaisyTopper(
  wasm: ManifoldToplevel,
  params: HeadbandExampleParams,
): TopperBuildResult {
  const { CrossSection } = wasm;
  const bandH = Math.max(4, params.bandHeightMm);
  const topperH = Math.max(2.0, params.topperHeightMm);
  const springH = Math.max(1.2, Math.min(topperH, params.springHeightMm));
  const outerR = Math.max(8, params.badgeRadiusMm);

  const flowerCenterY = params.springLengthMm + outerR * 0.85;
  const petalCount = 8;
  const petalLen = outerR * 0.62;
  const petalW = outerR * 0.36;
  const petalOffset = outerR * 0.48;

  let daisyCross: CrossSection | null = null;
  for (let i = 0; i < petalCount; i++) {
    const angleDeg = (i * 360) / petalCount;
    const petal = CrossSection.circle(petalLen / 2, 16)
      .scale([petalW / petalLen, 1.0])
      .translate([0, petalOffset])
      .rotate(angleDeg)
      .translate([0, flowerCenterY]);
    const next: CrossSection = daisyCross ? daisyCross.add(petal) : petal;
    if (daisyCross) {
      daisyCross.delete();
      petal.delete();
    }
    daisyCross = next;
  }

  const centerR = outerR * 0.34;
  const centerCross = CrossSection.circle(centerR, 24).translate([0, flowerCenterY]);
  const fullDaisy = daisyCross!.add(centerCross);
  daisyCross!.delete();

  const saddleCross = buildTopperSaddleCrossSection(wasm);

  const botSurf: Point2D = [0, 2.2];
  const topSurf: Point2D = [0, params.springLengthMm];
  const springCs = buildFullSegmentZSpring(
    wasm,
    botSurf,
    topSurf,
    [0, 1],
    DEFAULT_SPRING_SWING_MM,
    1,
  );

  const baseThick = saddleCross.add(fullDaisy);
  const rawThin = baseThick.add(springCs);
  springCs.delete();
  const expThin = rawThin.offset(DEFAULT_JOINT_FILLET_MM, 'Round', 1.0, 16);
  rawThin.delete();
  const thinRaw = expThin.offset(-DEFAULT_JOINT_FILLET_MM, 'Round', 1.0, 16);
  expThin.delete();
  // Guarantee no fillet or artwork protrudes below the crown mating plane (y = 0)
  // onto the flat face of the headband clip.
  const clipRect = CrossSection.square([2000, 1000], true).translate([0, 500]);
  const thinClipped = thinRaw.intersect(clipRect);
  thinRaw.delete();
  clipRect.delete();
  const thinCross = thinClipped.simplify(0.01);
  thinClipped.delete();

  const { plugSolid, plugBase2D } = buildTaperedDovetailPlug(wasm, bandH, params.clearanceMm);

  const daisySolid = fullDaisy.extrude(topperH);
  const centerSolid = centerCross.extrude(0.9).translate([0, 0, topperH]);
  const saddleSolid = saddleCross.extrude(topperH);
  const springSolid = thinCross.extrude(springH);

  let topperSolid = plugSolid.add(saddleSolid);
  plugSolid.delete();
  saddleSolid.delete();
  for (const part of [daisySolid, centerSolid, springSolid]) {
    const next = topperSolid.add(part);
    topperSolid.delete();
    part.delete();
    topperSolid = next;
  }

  const topperFootprint = thinCross.add(plugBase2D);
  thinCross.delete();
  plugBase2D.delete();
  saddleCross.delete();
  fullDaisy.delete();
  baseThick.delete();

  return { topperSolid, topperFootprint, topperInlay: centerCross };
}

export function buildHeadbandExampleManifolds(
  wasm: ManifoldToplevel,
  params: HeadbandExampleParams,
): ComposedHeadbandResult {
  return composeModularHeadband(wasm, params, (w) => buildSingleSpringDaisyTopper(w, params), -8);
}

export function buildHeadbandExampleGeometry(
  wasm: ManifoldToplevel,
  params: HeadbandExampleParams,
): BufferGeometry {
  const { headbandPart, topperPart, headbandCross, topperCross, topperInlayCross } =
    buildHeadbandExampleManifolds(wasm, params);
  headbandCross.delete();
  topperCross.delete();
  topperInlayCross?.delete();
  const combined = headbandPart.add(topperPart);
  headbandPart.delete();
  topperPart.delete();
  const geom = manifoldToBufferGeometry(combined, HEADBAND_COLOR);
  combined.delete();
  return geom;
}

export function drawHeadbandExamplePreview2D(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  params: HeadbandExampleParams,
): void {
  drawHeadbandPreview2D(
    ctx,
    width,
    height,
    'Headband Example',
    params.assembled,
    params.clearanceMm,
    (wasm) => buildHeadbandExampleManifolds(wasm, params),
  );
}

/** Builder for the built-in modular headband example (`headband` plugin). */
export const headbandExample3dBuilder = {
  buildObjects(params: HeadbandExampleParams, wireframe: boolean): Object3D[] {
    const wasm = getLoadedManifold();
    if (!wasm) return [];
    const { headbandPart, topperPart, headbandCross, topperCross, topperInlayCross } =
      buildHeadbandExampleManifolds(wasm, params);
    headbandCross.delete();
    topperCross.delete();
    topperInlayCross?.delete();

    const bandMesh = createPrintMesh(
      manifoldToBufferGeometry(headbandPart, HEADBAND_COLOR),
      wireframe,
      false,
    );
    const topperMesh = createPrintMesh(
      manifoldToBufferGeometry(topperPart, TOPPER_COLOR),
      wireframe,
      false,
    );
    headbandPart.delete();
    topperPart.delete();
    return [bandMesh, topperMesh];
  },
  buildSTLGeometry(params: HeadbandExampleParams): STLResult | null {
    const wasm = getLoadedManifold();
    if (!wasm) return null;
    return {
      geometry: buildHeadbandExampleGeometry(wasm, params),
      filenamePrefix: `headband-example${params.assembled ? '-assembled' : '-plate'}`,
      header: 'Modular Headband Example (mm)',
    };
  },
};
