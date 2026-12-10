import type { Manifold, ManifoldToplevel } from 'manifold-3d';
import {
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  DoubleSide,
  Line,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  type Object3D,
} from 'three';
import { getLoadedManifold, manifoldToBufferGeometry } from '../utils/manifold';
import type { STLResult } from '../utils/stl';
import { svgPathToPolygons, type Point2D } from '../utils/svgPolygon';
import { createPrintMesh } from '../views/printableScene';

export interface ClipParams {
  extrudeDepth: number;
  boxWidth: number;
  slotWidth: number;
  crossWidth: number;
  clearance: number;
}

/**
 * Pixel-to-millimeter scale calibrated from the 21 mm broken base (132 px = 21 mm).
 */
const PX_TO_MM = 21.0 / 132.0;

/** Base box height in mm (matches the ~21.16 mm base of the intact clip). */
export const CLIP_BOX_HEIGHT_MM = 21.16;
/** Solid floor/wall thickness at the bottom of the box in mm. */
export const CLIP_BOX_FLOOR_MM = 2.0;
/** Extra box length past `boxWidth` (mm) to enclose the `+` cross-bar (`23.5 + 6.0 = 29.5 mm`). */
export const CLIP_PLUS_MARGIN_MM = 6.0;

/**
 * Traced upside-down U-clip + 21 mm base box in SVG coordinates (mm, Y-down).
 * Origin (0, 0) is the top-left of the bounding box; the box starts at `BOX_LEFT_MM`.
 */
const OX = 24.0;
const OY = 60.5;
const toMm = (px: number, py: number): [number, number] => [
  Number(((px - OX) * PX_TO_MM).toFixed(3)),
  Number(((py - OY) * PX_TO_MM).toFixed(3)),
];

const R_OUT = Number((29.5 * PX_TO_MM).toFixed(3));
const R_IN = Number((R_OUT - 1.8).toFixed(3));
const R_TIP = 0.9;

const P_BOX_TL = toMm(97.5, 172.0);
const P_U_OUT_R = toMm(83.0, 90.0);
const P_U_OUT_L = toMm(24.0, 90.0);
const P_LEG_OUT_BEND = toMm(81.0, 224.0);
const P_TIP_L = toMm(76.0, 265.0);
const P_TIP_R = toMm(87.314, 266.5);
const P_LEG_IN_BEND = toMm(92.5, 228.0);
const P_LEG_IN_KNUCKLE = toMm(90.75, 218.0);
const P_U_IN_L = toMm(35.314, 90.0);
const P_U_IN_R = toMm(71.51, 90.0);
const P_LEG_R_BOT = toMm(107.81, 295.0);
const P_BOT_L = toMm(115.0, 305.0);
const P_BOT_Q = toMm(109.5, 305.0);

/** X coordinate (mm) where the rectangular box begins on the right of the U-clip. */
export const CLIP_BOX_LEFT_MM = P_BOT_L[0];
/** Y coordinate (mm, SVG Y-down) of the top of the box. */
export const CLIP_BOX_TOP_MM = P_BOX_TL[1];
/** Y coordinate (mm, SVG Y-down) of the bottom of the box. */
export const CLIP_BOX_BOTTOM_MM = P_BOT_L[1];

/** Build the SVG `<path d="...">` for the U-clip + parametric `boxWidth` box in mm (Y-down). */
export function buildClipSvgPath(boxWidth: number): string {
  const totalBoxW = Math.max(5, boxWidth) + CLIP_PLUS_MARGIN_MM;
  const boxRight = Number((CLIP_BOX_LEFT_MM + totalBoxW).toFixed(3));
  return [
    `M ${P_BOX_TL[0]} ${P_BOX_TL[1]}`,
    `L ${P_U_OUT_R[0]} ${P_U_OUT_R[1]}`,
    `A ${R_OUT} ${R_OUT} 0 0 0 ${P_U_OUT_L[0]} ${P_U_OUT_L[1]}`,
    `L ${P_LEG_OUT_BEND[0]} ${P_LEG_OUT_BEND[1]}`,
    `L ${P_TIP_L[0]} ${P_TIP_L[1]}`,
    `A ${R_TIP} ${R_TIP} 0 0 0 ${P_TIP_R[0]} ${P_TIP_R[1]}`,
    `L ${P_LEG_IN_BEND[0]} ${P_LEG_IN_BEND[1]}`,
    `L ${P_LEG_IN_KNUCKLE[0]} ${P_LEG_IN_KNUCKLE[1]}`,
    `L ${P_U_IN_L[0]} ${P_U_IN_L[1]}`,
    `A ${R_IN} ${R_IN} 0 0 1 ${P_U_IN_R[0]} ${P_U_IN_R[1]}`,
    `L ${P_LEG_R_BOT[0]} ${P_LEG_R_BOT[1]}`,
    `Q ${P_BOT_Q[0]} ${P_BOT_Q[1]} ${P_BOT_L[0]} ${P_BOT_L[1]}`,
    `L ${boxRight} ${CLIP_BOX_BOTTOM_MM}`,
    `L ${boxRight} ${CLIP_BOX_TOP_MM}`,
    'Z',
  ].join(' ');
}

/**
 * Build the Z-up `Manifold` solid for the traced clip + box with a top-down `+` cutout
 * in the box, sitting on `z = 0`. Caller must call `.delete()` on the returned Manifold.
 */
function buildClipManifold(wasm: ManifoldToplevel, params: ClipParams): Manifold {
  const { CrossSection, Manifold } = wasm;

  const boxW = Math.max(5, params.boxWidth);
  const totalBoxW = boxW + CLIP_PLUS_MARGIN_MM;
  const depth = Math.max(3, params.extrudeDepth);
  const slotZ = Math.max(0.4, params.slotWidth + 2 * params.clearance);
  const crossZ = Math.max(slotZ, params.crossWidth + 2 * params.clearance);

  const svgPath = buildClipSvgPath(boxW);
  const rawRings = svgPathToPolygons(svgPath, { stepMm: 0.35, center: false, flipY: true });

  // Center the bounding box around (0, 0) in XY
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const ring of rawRings) {
    for (const [x, y] of ring) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const centeredRings: Point2D[][] = rawRings.map((ring) =>
    ring.map(([x, y]) => [x - cx, y - cy]),
  );

  const cross = new CrossSection(centeredRings, 'NonZero');
  const body = cross.extrude(depth);
  cross.delete();

  // Box bounds in centered XY coordinates (remember flipY negated SVG Y)
  const boxLeftX = CLIP_BOX_LEFT_MM - cx;
  const boxBotY = -CLIP_BOX_BOTTOM_MM - cy;
  const boxTopY = -CLIP_BOX_TOP_MM - cy;
  const cutoutBotY = boxBotY + CLIP_BOX_FLOOR_MM;
  const cutoutH = Math.max(2, boxTopY - cutoutBotY + 0.2);

  // 1) Main slot along X (for the 1.7 mm + clearance base plate), open at top (+Y) and right (+X)
  const slotBar = Manifold.cube([totalBoxW + 0.2, cutoutH, slotZ], false).translate([
    boxLeftX,
    cutoutBotY,
    (depth - slotZ) / 2,
  ]);

  // 2) Cross bar of the '+' along Z ("forward and backward"), 8 mm wide x 2.5 mm thick (+ clearance) at the 21 mm mark
  const crossThickX = Math.max(slotZ, 2.5 + 2 * params.clearance);
  const crossBarX = boxLeftX + boxW - crossThickX / 2;
  const crossBar = Manifold.cube([crossThickX, cutoutH, crossZ], false).translate([
    crossBarX,
    cutoutBotY,
    (depth - crossZ) / 2,
  ]);

  const cutoutParts: Manifold[] = [slotBar, crossBar];

  // Trim excess front/back mass from the upper box, leaving a `wall` mm border
  // on the left/bottom and `wall` mm walls hugging the '+' slot & cross-bar.
  const wall = 2.0;
  const trimLeftX = boxLeftX + wall;
  const crossWrapLeftX = Math.max(trimLeftX, crossBarX - wall);
  const rightEndX = boxLeftX + totalBoxW + 0.2;

  const addSideTrims = (xStart: number, xEnd: number, keepHalfZ: number): void => {
    const w = xEnd - xStart;
    const trimDepth = depth / 2 - keepHalfZ;
    if (w <= 0.1 || trimDepth <= 0.1) return;
    const front = Manifold.cube([w, cutoutH, trimDepth + 0.1], false).translate([
      xStart,
      cutoutBotY,
      -0.1,
    ]);
    const back = Manifold.cube([w, cutoutH, trimDepth + 0.1], false).translate([
      xStart,
      cutoutBotY,
      depth / 2 + keepHalfZ,
    ]);
    cutoutParts.push(front, back);
  };

  addSideTrims(trimLeftX, crossWrapLeftX, slotZ / 2 + wall);
  addSideTrims(crossWrapLeftX, rightEndX, crossZ / 2 + wall);

  let cutout = cutoutParts[0];
  for (let i = 1; i < cutoutParts.length; i++) {
    const next = cutout.add(cutoutParts[i]);
    if (i > 1) cutout.delete();
    cutout = next;
  }
  const flat = body.subtract(cutout);

  // Stand the clip upright on the z = 0 build plate (+Z up, extrusion along Y)
  // so the '+' cutout faces top-down (+Z -> -Z) into the box.
  const upright = flat.rotate([90, 0, 0]);
  const bounds = upright.boundingBox();
  const positioned = upright.translate([
    -(bounds.min[0] + bounds.max[0]) / 2,
    -(bounds.min[1] + bounds.max[1]) / 2,
    -bounds.min[2],
  ]);

  // Round the two right-hand corners of the base in the XY plane with a single half-circle
  const posBounds = positioned.boundingBox();
  const rEndXY = depth / 2;
  const capCenterX = posBounds.max[0] - rEndXY;
  const hTotal = posBounds.max[2] - posBounds.min[2] + 0.4;
  const zLow = posBounds.min[2] - 0.2;
  const leftKeep = Manifold.cube(
    [capCenterX - posBounds.min[0] + 0.2, depth + 0.4, hTotal],
    false,
  ).translate([posBounds.min[0] - 0.2, -rEndXY - 0.2, zLow]);
  const endCyl = Manifold.cylinder(hTotal, rEndXY, rEndXY, 64).translate([capCenterX, 0, zLow]);
  const keepMask = leftKeep.add(endCyl);
  const rounded = positioned.intersect(keepMask);

  for (const part of cutoutParts) part.delete();
  cutout.delete();
  body.delete();
  flat.delete();
  upright.delete();
  positioned.delete();
  leftKeep.delete();
  endCyl.delete();
  keepMask.delete();

  return rounded;
}

/** Build a Z-up `BufferGeometry` for the clip repair part in millimeters sitting on `z = 0`. */
export function buildClipGeometry(wasm: ManifoldToplevel, params: ClipParams): BufferGeometry {
  const clip = buildClipManifold(wasm, params);
  const geometry = manifoldToBufferGeometry(clip, 0x22c55e);
  clip.delete();
  return geometry;
}

/** Draw a 2D preview of the traced clip profile, 21 mm box, and `+` cutout dimensions. */
export function drawClipPreview2D(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  params: ClipParams,
): void {
  ctx.fillStyle = '#14161c';
  ctx.fillRect(0, 0, width, height);

  const totalW = CLIP_BOX_LEFT_MM + Math.max(5, params.boxWidth) + CLIP_PLUS_MARGIN_MM;
  const totalH = CLIP_BOX_BOTTOM_MM;
  const scale = (Math.min(width, height) * 0.78) / Math.max(totalW, totalH);
  const offsetX = (width - totalW * scale) / 2;
  const offsetY = (height - totalH * scale) / 2;

  ctx.save();
  ctx.translate(offsetX, offsetY);
  ctx.scale(scale, scale);

  const path = new Path2D(buildClipSvgPath(params.boxWidth));
  ctx.fillStyle = '#22c55e';
  ctx.fill(path, 'nonzero');
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
  ctx.lineWidth = 0.25;
  ctx.stroke(path);

  // Highlight the top-down '+' pocket region inside the box
  const boxW = Math.max(5, params.boxWidth);
  const totalBoxW = boxW + CLIP_PLUS_MARGIN_MM;
  const slotTop = CLIP_BOX_TOP_MM;
  const slotBot = CLIP_BOX_BOTTOM_MM - CLIP_BOX_FLOOR_MM;
  const slotW = Math.max(0.4, params.slotWidth + 2 * params.clearance);

  ctx.fillStyle = 'rgba(20, 22, 28, 0.45)';
  ctx.fillRect(CLIP_BOX_LEFT_MM, slotTop, totalBoxW, slotBot - slotTop);

  // '+' cross-bar guide at the 21 mm mark (`boxWidth`)
  ctx.fillStyle = 'rgba(20, 22, 28, 0.75)';
  ctx.fillRect(
    CLIP_BOX_LEFT_MM + boxW - slotW / 2,
    slotTop,
    slotW,
    slotBot - slotTop,
  );
  ctx.restore();

  // Dimension readout
  const totalSlot = (params.slotWidth + 2 * params.clearance).toFixed(2);
  const totalCross = (params.crossWidth + 2 * params.clearance).toFixed(2);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.8)';
  ctx.font = '12px monospace';
  ctx.fillText(
    `Box: ${params.boxWidth.toFixed(1)} mm | Slot: ${totalSlot} mm | + Cross (Z): ${totalCross} mm | Depth: ${params.extrudeDepth.toFixed(1)} mm`,
    14,
    height - 14,
  );
}

/** Create a 3D dimension line with end ticks and a flat text label `Mesh`. */
function createDimensionMarker(
  start: [number, number, number],
  end: [number, number, number],
  tickDir: [number, number, number],
  label: string,
  color = 0x38bdf8,
): Object3D[] {
  const t = 1.2;
  const verts = [
    ...start,
    ...end,
    start[0] - tickDir[0] * t,
    start[1] - tickDir[1] * t,
    start[2] - tickDir[2] * t,
    start[0] + tickDir[0] * t,
    start[1] + tickDir[1] * t,
    start[2] + tickDir[2] * t,
    end[0] - tickDir[0] * t,
    end[1] - tickDir[1] * t,
    end[2] - tickDir[2] * t,
    end[0] + tickDir[0] * t,
    end[1] + tickDir[1] * t,
    end[2] + tickDir[2] * t,
  ];
  const segGeom = new BufferGeometry();
  segGeom.setAttribute('position', new BufferAttribute(new Float32Array(verts), 3));
  const line: Line = new LineSegments(segGeom, new LineBasicMaterial({ color }));

  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = 'rgba(20, 22, 28, 0.85)';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.strokeStyle = `#${color.toString(16).padStart(6, '0')}`;
  ctx.lineWidth = 3;
  ctx.strokeRect(2, 2, canvas.width - 4, canvas.height - 4);
  ctx.fillStyle = '#f8fafc';
  ctx.font = 'bold 28px monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, canvas.width / 2, canvas.height / 2);

  const tex = new CanvasTexture(canvas);
  const labelMesh = new Mesh(
    new PlaneGeometry(10, 2.5),
    new MeshBasicMaterial({
      map: tex,
      transparent: true,
      side: DoubleSide,
      depthTest: false,
    }),
  );
  const mid: [number, number, number] = [
    (start[0] + end[0]) / 2 + tickDir[0] * 3.0,
    (start[1] + end[1]) / 2 + tickDir[1] * 3.0,
    (start[2] + end[2]) / 2 + tickDir[2] * 3.0,
  ];
  labelMesh.position.set(mid[0], mid[1], mid[2]);
  labelMesh.rotation.x = Math.PI / 4;
  labelMesh.renderOrder = 10;

  return [line, labelMesh];
}

/** Builder for the traced clip repair part (`clip` mode). */
export const clip3dBuilder = {
  buildObjects(params: ClipParams, wireframe: boolean): Object3D[] {
    const wasm = getLoadedManifold();
    if (!wasm) return [];
    const clip = buildClipManifold(wasm, params);
    const bounds = clip.boundingBox();
    const mesh = createPrintMesh(manifoldToBufferGeometry(clip, 0x22c55e), wireframe);
    clip.delete();

    const [minX, minY, minZ] = bounds.min;
    const [maxX, maxY, maxZ] = bounds.max;
    const boxW = Math.max(5, params.boxWidth);
    const totalBoxW = boxW + CLIP_PLUS_MARGIN_MM;
    const boxLeftX = maxX - totalBoxW;
    const boxTopZ = minZ + CLIP_BOX_HEIGHT_MM;
    const slotW = Math.max(0.4, params.slotWidth + 2 * params.clearance);
    const crossW = Math.max(slotW, params.crossWidth + 2 * params.clearance);

    const markers: Object3D[] = [
      // Extrusion width (Y) on the right side
      ...createDimensionMarker(
        [maxX + 4, minY, 0.2],
        [maxX + 4, maxY, 0.2],
        [1, 0, 0],
        `${(maxY - minY).toFixed(1)}mm`,
        0x38bdf8,
      ),
      // 21 mm base box depth to '+' center (X) at the front
      ...createDimensionMarker(
        [boxLeftX, minY - 4, 0.2],
        [boxLeftX + boxW, minY - 4, 0.2],
        [0, -1, 0],
        `${boxW.toFixed(1)}mm`,
        0xfacc15,
      ),
      // '+' cross width (Y) on top of the box
      ...createDimensionMarker(
        [boxLeftX + boxW, -crossW / 2, boxTopZ + 1.5],
        [boxLeftX + boxW, crossW / 2, boxTopZ + 1.5],
        [0, 0, 1],
        `+ ${crossW.toFixed(1)}mm`,
        0xf472b6,
      ),
      // Long arm of the '+' slot (total X length from inner wall through right exit)
      ...createDimensionMarker(
        [boxLeftX, 0, boxTopZ + 2.8],
        [maxX, 0, boxTopZ + 2.8],
        [0, 0, 1],
        `arm ${totalBoxW.toFixed(1)}mm`,
        0xfb923c,
      ),
      // Slot width (Y) at the right end of the box
      ...createDimensionMarker(
        [maxX + 1.5, -slotW / 2, boxTopZ + 0.5],
        [maxX + 1.5, slotW / 2, boxTopZ + 0.5],
        [1, 0, 0],
        `slot ${slotW.toFixed(1)}`,
        0xa78bfa,
      ),
      // Total height (Z) on the left
      ...createDimensionMarker(
        [minX - 4, 0, minZ],
        [minX - 4, 0, maxZ],
        [-1, 0, 0],
        `H ${(maxZ - minZ).toFixed(1)}`,
        0x4ade80,
      ),
    ];

    return [mesh, ...markers];
  },
  buildSTLGeometry(params: ClipParams): STLResult | null {
    const wasm = getLoadedManifold();
    if (!wasm) return null;
    return {
      geometry: buildClipGeometry(wasm, params),
      filenamePrefix: `clip-repair-${Math.round(params.boxWidth)}mm`,
      header: 'Clip Repair (mm)',
    };
  },
};
