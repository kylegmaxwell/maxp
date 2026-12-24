import type { CrossSection, ManifoldToplevel } from 'manifold-3d';
import type { BufferGeometry, Object3D } from 'three';
import { getLoadedManifold, manifoldToBufferGeometry } from '../utils/manifold';
import type { STLResult } from '../utils/stl';
import { createPrintMesh } from '../views/printableScene';
import {
  buildSpringFromSaddle,
  buildTaperedDovetailPlug,
  buildTopperSaddleCrossSection,
  composeModularHeadband,
  DEFAULT_JOINT_FILLET_MM,
  drawHeadbandPreview2D,
  HEADBAND_COLOR,
  TOPPER_COLOR,
  type ComposedHeadbandResult,
  type HeadbandBaseParams,
  type TopperBuildResult,
} from './headband3dBuilder';

export interface HeadbandExampleParams extends HeadbandBaseParams {
  topperHeightMm: number;
  springHeightMm: number;
  springLengthMm: number;
  badgeRadiusMm: number;
}

/**
 * Built-in example topper: 1 centered Z-spring from the standard saddle + a daisy flower.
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
  const springCs = buildSpringFromSaddle(wasm, 0.5, [0, params.springLengthMm]);

  const baseThick = saddleCross.add(fullDaisy);
  const rawThin = baseThick.add(springCs);
  springCs.delete();
  const expThin = rawThin.offset(DEFAULT_JOINT_FILLET_MM, 'Round', 1.0, 16);
  rawThin.delete();
  const thinRaw = expThin.offset(-DEFAULT_JOINT_FILLET_MM, 'Round', 1.0, 16);
  expThin.delete();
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
