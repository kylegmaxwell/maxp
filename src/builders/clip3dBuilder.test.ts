import { describe, expect, it } from 'vitest';
import { getManifold } from '../utils/manifold';
import { geometryToBinarySTL } from '../utils/stl';
import { buildClipGeometry } from './clip3dBuilder';

describe('clip3dBuilder', () => {
  it('builds a Z-up watertight clip repair mesh sitting on z=0 with top-down + cutout', async () => {
    const wasm = await getManifold();
    const geom = buildClipGeometry(wasm, {
      extrudeDepth: 25.0,
      boxWidth: 23.5,
      slotWidth: 1.7,
      crossWidth: 8.0,
      clearance: 0.2,
    });
    const pos = geom.getAttribute('position');
    const idx = geom.getIndex();
    expect(pos.count).toBeGreaterThan(0);
    expect(idx).not.toBeNull();

    let minZ = Infinity;
    let maxZ = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i);
      const z = pos.getZ(i);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
      minZ = Math.min(minZ, z);
      maxZ = Math.max(maxZ, z);
    }

    expect(minZ).toBeCloseTo(0, 4);
    expect(maxZ).toBeGreaterThan(35);
    expect(maxY - minY).toBeCloseTo(25.0, 4);

    const stl = geometryToBinarySTL(geom, 'Clip Repair (mm)');
    const numTris = Math.floor(idx!.count / 3);
    expect(stl.byteLength).toBe(84 + numTris * 50);

    geom.dispose();
  });
});
