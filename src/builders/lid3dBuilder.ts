import type { Manifold, ManifoldToplevel } from 'manifold-3d';
import type { BufferGeometry, Object3D } from 'three';
import { getLoadedManifold, manifoldToBufferGeometry } from '../utils/manifold';
import type { STLResult } from '../utils/stl';
import { svgPathToPolygons } from '../utils/svgPolygon';
import { createPrintMesh } from '../views/printableScene';

export interface LidParams {
  innerDiameter: number;
  lipHeight: number;
}

/** Hardcoded parametric lid constants in mm. */
export const LID_WALL_THICKNESS_MM = 2.4;
export const LID_TOP_THICKNESS_MM = 4.0;
export const LID_CARVE_DEPTH_MM = 2.0;
export const LID_DETAIL_DEPTH_MM = 0.0;
export const LID_BLACK_SWAP_OFFSET_MM = 1.8;
export const LID_MOTIF_SCALE = 0.72;
export const LID_SEGMENTS = 96;

/**
 * Sitting cat silhouette (0..100 SVG space, body symmetric around x = 46).
 * Carved to `totalH - LID_CARVE_DEPTH_MM`.
 */
export const CAT_SILHOUETTE_SVG = [
  // Head & ears (symmetric around x = 46)
  'M 18 10',
  'C 25 11 32 15 36 20',
  'C 42 18 50 18 56 20',
  'C 60 15 67 11 74 10',
  'C 77 18 76 26 74 32',
  'C 77 39 74 49 65 55',
  // Right body down to curled tail
  'C 68 61 70 67 70 73',
  // Curled tail on right (inner edge -> round tip -> outer edge, non-intersecting)
  'C 79 72 84 67 83 61',
  'C 82 58 80 57 79 54',
  'C 78 49 85 47 89 51',
  'C 94 56 94 70 88 78',
  'C 83 82 77 83 71 82',
  // Symmetric hips & angled front legs around x = 46:
  // Right hip -> angled slit -> right front paw -> center slit -> left front paw -> angled slit -> left hip
  'C 70 86 64 87 58 85',
  'C 59 77 61 70 64 65',
  'C 65 63 63 62 62 64',
  'C 59 69 57 77 56 86',
  'C 54 91 49 91 47 87',
  'C 47 79 47.5 72 47 68',
  'C 47 66 45 66 45 68',
  'C 44.5 72 45 79 45 87',
  'C 43 91 38 91 36 86',
  'C 35 77 33 69 30 64',
  'C 29 62 27 63 28 65',
  'C 31 70 33 77 34 85',
  'C 28 87 22 86 21 82',
  // Left body & head (mirrors right side)
  'C 21 73 23 62 27 55',
  'C 18 49 15 39 18 32',
  'C 16 26 15 18 18 10 Z',
  // Short outward whiskers (unioned via Positive/nonzero fill rule)
  'M 11 40 L 20 41.5 L 20 43 L 11 41.5 Z',
  'M 11 45.5 L 20 44.5 L 20 46 L 11 47 Z',
  'M 72 41.5 L 81 40 L 81 41.5 L 72 43 Z',
  'M 72 44.5 L 81 45.5 L 81 47 L 72 46 Z',
].join(' ');

/**
 * Raised face details inside the cat silhouette (same 0..100 SVG space, symmetric around x = 46).
 * Kept at `totalH - LID_DETAIL_DEPTH_MM` so they print in the top layer
 * while staying recessed below the `totalH` lid rim.
 */
export const CAT_DETAILS_SVG = [
  // Left eye (center x = 36.5, with cutout highlight dot)
  'M 32.5 41 C 32.5 36 40.5 36 40.5 41 C 40.5 46 32.5 46 32.5 41 Z',
  'M 37 39.5 C 37 38.3 39 38.3 39 39.5 C 39 40.7 37 40.7 37 39.5 Z',
  // Right eye (center x = 55.5, with cutout highlight dot)
  'M 51.5 41 C 51.5 36 59.5 36 59.5 41 C 59.5 46 51.5 46 51.5 41 Z',
  'M 56 39.5 C 56 38.3 58 38.3 58 39.5 C 58 40.7 56 40.7 56 39.5 Z',
  // Cute ':3' nose & mouth (centered at x = 46, ~1 mm thick stroke for 0.4 mm nozzle)
  'M 44.5 43 L 47.5 43 L 46 45 Z',
  'M 40.5 45.8 C 41.5 49.5 45 49.5 46 46.8 C 47 49.5 50.5 49.5 51.5 45.8 L 50.2 44.8 C 49.2 47.4 47.2 47.4 46.2 45.0 L 45.8 45.0 C 44.8 47.4 42.8 47.4 41.8 44.8 Z',
].join(' ');

/**
 * Build the Z-up `Manifold` solid for the parametric cat food jar lid in millimeters
 * sitting on `z = 0`. Caller is responsible for calling `.delete()` on the returned Manifold.
 */
function buildCatLidManifold(wasm: ManifoldToplevel, params: LidParams): Manifold {
  const { CrossSection, Manifold } = wasm;

  const innerR = Math.max(5, params.innerDiameter / 2);
  const outerR = innerR + LID_WALL_THICKNESS_MM;
  const lipH = Math.max(1, params.lipHeight);
  const totalH = lipH + LID_TOP_THICKNESS_MM;

  const outerBody = Manifold.cylinder(totalH, outerR, outerR, LID_SEGMENTS);
  const innerCavity = Manifold.cylinder(lipH, innerR, innerR, LID_SEGMENTS);
  const shell = outerBody.subtract(innerCavity);

  // Align both SVG layers in the same 0..100 coordinate frame before scaling to mm
  const motifScale = (params.innerDiameter * LID_MOTIF_SCALE) / 100;
  const toCenteredMm = (d: string): [number, number][][] =>
    svgPathToPolygons(d, { stepMm: 0.6, center: false }).map((ring) =>
      ring.map(([x, y]) => [(x - 52) * motifScale, (y + 50) * motifScale]),
    );

  const catRings = toCenteredMm(CAT_SILHOUETTE_SVG);
  const detailRings = toCenteredMm(CAT_DETAILS_SVG);

  let lid = shell;
  const disposables: Array<{ delete(): void }> = [outerBody, innerCavity];

  if (catRings.length > 0) {
    const catCross = new CrossSection(catRings, 'NonZero');
    const catCarve = catCross
      .extrude(LID_CARVE_DEPTH_MM + 0.05)
      .translate([0, 0, totalH - LID_CARVE_DEPTH_MM]);
    const carved = lid.subtract(catCarve);
    disposables.push(catCross, catCarve, lid);
    lid = carved;
  }

  if (detailRings.length > 0) {
    const detailCross = new CrossSection(detailRings, 'EvenOdd');
    const detailHeight = LID_CARVE_DEPTH_MM - LID_DETAIL_DEPTH_MM;
    const detailBoss = detailCross
      .extrude(detailHeight + 0.1)
      .translate([0, 0, totalH - LID_CARVE_DEPTH_MM - 0.1]);
    const withDetails = lid.add(detailBoss);
    disposables.push(detailCross, detailBoss, lid);
    lid = withDetails;
  }

  for (const d of disposables) d.delete();

  return lid;
}

/**
 * Build a Z-up parametric cat food jar lid `BufferGeometry` in millimeters sitting on `z = 0`.
 */
export function buildCatLidGeometry(wasm: ManifoldToplevel, params: LidParams): BufferGeometry {
  const lid = buildCatLidManifold(wasm, params);
  const geometry = manifoldToBufferGeometry(lid, 0x22c55e);
  lid.delete();
  return geometry;
}

/** Draw a 2D top-down preview of the lid circles and cat SVG layers onto the left canvas. */
export function drawLidPreview2D(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  params: LidParams,
): void {
  ctx.fillStyle = '#14161c';
  ctx.fillRect(0, 0, width, height);

  const outerD = params.innerDiameter + 2 * LID_WALL_THICKNESS_MM;
  const pxPerMm = (Math.min(width, height) * 0.82) / outerD;
  const cx = width / 2;
  const cy = height / 2;

  // Green lid top disc + inner diameter guide ring
  ctx.beginPath();
  ctx.arc(cx, cy, (outerD / 2) * pxPerMm, 0, Math.PI * 2);
  ctx.fillStyle = '#22c55e';
  ctx.fill();

  ctx.beginPath();
  ctx.arc(cx, cy, (params.innerDiameter / 2) * pxPerMm, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Cat silhouette (black recessed floor) + raised face details (green)
  const motifScalePx = ((params.innerDiameter * LID_MOTIF_SCALE) / 100) * pxPerMm;
  ctx.save();
  ctx.translate(cx - 52 * motifScalePx, cy - 50 * motifScalePx);
  ctx.scale(motifScalePx, motifScalePx);

  ctx.fillStyle = '#1c1e22';
  ctx.fill(new Path2D(CAT_SILHOUETTE_SVG), 'nonzero');

  ctx.fillStyle = '#22c55e';
  ctx.fill(new Path2D(CAT_DETAILS_SVG), 'evenodd');
  ctx.restore();
}

/** Builder for the parametric cat food jar lid (`lid` mode). */
export const lid3dBuilder = {
  buildObjects(params: LidParams, wireframe: boolean): Object3D[] {
    const wasm = getLoadedManifold();
    if (!wasm) return [];
    const totalH = Math.max(1, params.lipHeight) + LID_TOP_THICKNESS_MM;
    const swapZ = totalH - LID_BLACK_SWAP_OFFSET_MM;
    const lid = buildCatLidManifold(wasm, params);
    const [topPart, bottomPart] = lid.splitByPlane([0, 0, 1], swapZ);
    const bottomMesh = createPrintMesh(manifoldToBufferGeometry(bottomPart, 0x1c1e22), wireframe);
    const topMesh = createPrintMesh(manifoldToBufferGeometry(topPart, 0x22c55e), wireframe);
    topPart.delete();
    bottomPart.delete();
    lid.delete();
    return [bottomMesh, topMesh];
  },
  buildSTLGeometry(params: LidParams): STLResult | null {
    const wasm = getLoadedManifold();
    if (!wasm) return null;
    return {
      geometry: buildCatLidGeometry(wasm, params),
      filenamePrefix: `cat-jar-lid-${Math.round(params.innerDiameter)}mm`,
      header: 'Cat Food Jar Lid (mm)',
    };
  },
};
