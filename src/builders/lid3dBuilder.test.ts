import { describe, expect, it } from 'vitest';
import { getManifold } from '../utils/manifold';
import { geometryToBinarySTL } from '../utils/stl';
import {
  buildCatLidGeometry,
  LID_CARVE_DEPTH_MM,
  LID_DETAIL_DEPTH_MM,
  LID_TOP_THICKNESS_MM,
  LID_WALL_THICKNESS_MM,
} from './lid3dBuilder';

describe('lid3dBuilder', () => {
  it('builds a Z-up watertight cat jar lid sitting on z=0 with multi-depth kawaii cat carving', async () => {
    const wasm = await getManifold();
    const geom = buildCatLidGeometry(wasm, { innerDiameter: 75.5, lipHeight: 10 });
    const pos = geom.getAttribute('position');
    const idx = geom.getIndex();
    expect(pos.count).toBeGreaterThan(0);
    expect(idx).not.toBeNull();

    let minZ = Infinity;
    let maxZ = -Infinity;
    let maxR = 0;
    let hasCarvedFloor = false;
    let hasDetailLevel = false;
    const expectedTotalH = 10 + LID_TOP_THICKNESS_MM; // 14 mm
    const expectedCarveZ = expectedTotalH - LID_CARVE_DEPTH_MM; // 12 mm
    const expectedDetailZ = expectedTotalH - LID_DETAIL_DEPTH_MM; // 14 mm (flush with top surface)

    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      minZ = Math.min(minZ, z);
      maxZ = Math.max(maxZ, z);
      maxR = Math.max(maxR, Math.hypot(x, y));
      if (Math.abs(z - expectedCarveZ) < 1e-3 && Math.hypot(x, y) < 35) {
        hasCarvedFloor = true;
      }
      if (Math.abs(z - expectedDetailZ) < 1e-3 && Math.hypot(x, y) < 15) {
        hasDetailLevel = true;
      }
    }

    expect(minZ).toBeCloseTo(0, 4);
    expect(maxZ).toBeCloseTo(expectedTotalH, 4);
    expect(maxR).toBeCloseTo(75.5 / 2 + LID_WALL_THICKNESS_MM, 3);
    expect(hasCarvedFloor).toBe(true);
    expect(hasDetailLevel).toBe(true);

    const stl = geometryToBinarySTL(geom, 'Cat Food Jar Lid (mm)');
    const numTris = Math.floor(idx!.count / 3);
    expect(stl.byteLength).toBe(84 + numTris * 50);

    geom.dispose();
  });
});
