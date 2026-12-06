import { describe, expect, it } from 'vitest';
import { getManifold, manifoldToBufferGeometry } from './manifold';
import { geometryToBinarySTL } from './stl';
import { svgPathToPolygons } from './svgPolygon';

describe('manifold bridge', () => {
  it('extrudes a polygon into a Z-up BufferGeometry sitting on z=0 and exports valid STL', async () => {
    const wasm = await getManifold();
    const { CrossSection, Manifold } = wasm;

    const cs = CrossSection.circle(15, 32);
    const cyl = cs.extrude(5);
    const geom = manifoldToBufferGeometry(cyl, 0x22c55e);

    const pos = geom.getAttribute('position');
    const col = geom.getAttribute('color');
    const idx = geom.getIndex();
    expect(pos.count).toBeGreaterThan(0);
    expect(col.count).toBe(pos.count);
    expect(idx).not.toBeNull();

    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let i = 0; i < pos.count; i++) {
      minZ = Math.min(minZ, pos.getZ(i));
      maxZ = Math.max(maxZ, pos.getZ(i));
    }
    expect(minZ).toBeCloseTo(0, 4);
    expect(maxZ).toBeCloseTo(5, 4);

    // Export indexed BufferGeometry to binary STL
    const stl = geometryToBinarySTL(geom, 'Test Manifold');
    const numTris = Math.floor(idx!.count / 3);
    expect(stl.byteLength).toBe(84 + numTris * 50);

    // Verify CSG boolean subtraction works on extruded SVG polygons
    const rings = svgPathToPolygons('M 0 0 L 20 0 L 20 20 L 0 20 Z M 5 5 L 15 5 L 15 15 L 5 15 Z', {
      targetSizeMm: 20,
    });
    const holey = new CrossSection(rings, 'EvenOdd').extrude(2);
    const fused = Manifold.union(cyl, holey.translate([0, 0, 5]));
    expect(fused.volume()).toBeGreaterThan(cyl.volume());

    cs.delete();
    cyl.delete();
    holey.delete();
    fused.delete();
    geom.dispose();
  });
});
