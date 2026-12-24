import { describe, expect, it } from 'vitest';
import { getManifold } from '../utils/manifold';
import { geometryToBinarySTL } from '../utils/stl';
import { BUILD_PLATE_SIZE_MM } from '../views/printableScene';
import {
  buildSpringFromSaddle,
  buildTopperSaddleCrossSection,
  SOCKET_HALF_NECK_MM,
} from './headband3dBuilder';
import {
  buildHeadbandExampleGeometry,
  buildHeadbandExampleManifolds,
  type HeadbandExampleParams,
} from './headbandExample3dBuilder';

const DEFAULT_PARAMS: HeadbandExampleParams = {
  headbandWidthMm: 138,
  bandThicknessMm: 2.6,
  bandHeightMm: 7.5,
  topperHeightMm: 3.8,
  springHeightMm: 3.0,
  springLengthMm: 28,
  badgeRadiusMm: 16,
  clearanceMm: 0.2,
  comfortTeeth: true,
  assembled: false,
};

describe('headband3dBuilder', () => {
  it('nests the headband and 1-spring example topper cleanly on one 180mm plate with zero overlap', async () => {
    const wasm = await getManifold();

    const { headbandPart, topperPart, headbandCross, topperCross, topperInlayCross } =
      buildHeadbandExampleManifolds(wasm, DEFAULT_PARAMS);

    const overlap = headbandCross.intersect(topperCross);
    expect(overlap.isEmpty()).toBe(true);
    overlap.delete();

    const bandPieces = headbandPart.decompose();
    const topperPieces = topperPart.decompose();
    expect(bandPieces.length).toBe(1);
    expect(topperPieces.length).toBe(1);
    for (const p of bandPieces) p.delete();
    for (const p of topperPieces) p.delete();

    headbandPart.delete();
    topperPart.delete();
    headbandCross.delete();
    topperCross.delete();
    topperInlayCross?.delete();

    const geom = buildHeadbandExampleGeometry(wasm, DEFAULT_PARAMS);
    const pos = geom.getAttribute('position');
    const idx = geom.getIndex();
    expect(pos.count).toBeGreaterThan(0);
    expect(idx).not.toBeNull();

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    expect(maxX - minX).toBeLessThanOrEqual(BUILD_PLATE_SIZE_MM);
    expect(maxY - minY).toBeLessThanOrEqual(BUILD_PLATE_SIZE_MM);
    expect(minZ).toBeCloseTo(0, 3);
    expect(maxZ).toBeCloseTo(DEFAULT_PARAMS.bandHeightMm, 2);

    const stl = geometryToBinarySTL(geom, 'Modular Headband Example (mm)');
    const numTris = Math.floor(idx!.count / 3);
    expect(stl.byteLength).toBe(84 + numTris * 50);

    geom.dispose();
  });

  it('keeps the topper saddle flush with y >= 0 and within the dovetail neck width', async () => {
    const wasm = await getManifold();
    const saddle = buildTopperSaddleCrossSection(wasm);
    const bounds = saddle.bounds();
    saddle.delete();

    expect(bounds.min[1]).toBeGreaterThanOrEqual(0);
    expect(bounds.min[0]).toBeGreaterThanOrEqual(-SOCKET_HALF_NECK_MM);
    expect(bounds.max[0]).toBeLessThanOrEqual(SOCKET_HALF_NECK_MM);
  });

  it('centers the default saddle spring symmetrically around x = 0', async () => {
    const wasm = await getManifold();
    const spring = buildSpringFromSaddle(wasm, 0.5, [0, 26]);
    const bounds = spring.bounds();
    spring.delete();

    expect(bounds.min[0]).toBeLessThan(0);
    expect(bounds.max[0]).toBeGreaterThan(0);
    expect(Math.abs(bounds.min[0] + bounds.max[0])).toBeLessThan(0.05);
  });

  it('keeps the topper a single solid piece even at maximum clearance', async () => {
    const wasm = await getManifold();
    const { headbandPart, topperPart, headbandCross, topperCross, topperInlayCross } =
      buildHeadbandExampleManifolds(wasm, { ...DEFAULT_PARAMS, clearanceMm: 0.6, assembled: true });

    const pieces = topperPart.decompose();
    expect(pieces.length).toBe(1);
    for (const p of pieces) p.delete();

    const overlap = headbandCross.intersect(topperCross);
    expect(overlap.isEmpty()).toBe(true);
    overlap.delete();

    headbandPart.delete();
    topperPart.delete();
    headbandCross.delete();
    topperCross.delete();
    topperInlayCross?.delete();
  });

  it('builds cleanly in assembled preview mode', async () => {
    const wasm = await getManifold();
    const geom = buildHeadbandExampleGeometry(wasm, { ...DEFAULT_PARAMS, assembled: true });
    expect(geom.getAttribute('position').count).toBeGreaterThan(0);
    geom.dispose();
  });
});
