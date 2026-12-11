import { Color } from 'three';
import { describe, expect, it } from 'vitest';
import {
  buildLevelStack,
  buildTerracedMeshGeometry,
  contourToPositions,
  createReferenceAxes,
  geometryToBinarySTL,
  levelToDepth,
} from './curve3dBuilder';

describe('curve3dBuilder', () => {
  it('maps levels 1:1 up to 5 and 10:1 above 5', () => {
    expect(levelToDepth(2)).toBe(2);
    expect(levelToDepth(5)).toBe(5);
    expect(levelToDepth(15)).toBe(6);
    expect(levelToDepth(25)).toBe(7);
  });

  it('converts a 2D contour into metric Z-up 3D [x=(re-centerRe)*mm, y=-im*mm, z=baseHeight-depth*heightScale] positions', () => {
    const contour = {
      points: [
        [-2, -1] as [number, number],
        [1.0, 0.5] as [number, number],
      ],
      closed: true,
    };
    const pos = contourToPositions(contour, 15, 2.0, 45, 50, -0.5);
    // level 15 -> depth 6 -> z = 45 - 12 = 33; re=-2 -> -75, im=-1 -> y=50; re=1 -> 75, im=0.5 -> y=-25
    expect(pos).toEqual(new Float32Array([-75, 50, 33, 75, -25, 33]));
  });

  it('drops levels 0 and 1 and samples 2..5 by 1 then steps of 10', () => {
    const stack = buildLevelStack(28, 50, 0.5);
    expect(stack.map((e) => e.level)).toEqual([2, 3, 4, 5, 15, 25, 28]);
    for (const entry of stack) {
      expect(entry.contour.closed).toBe(true);
      expect(entry.contour.points.length).toBeGreaterThanOrEqual(4);
    }
  });

  it('includes the fractional top level when maxLevel is non-integer', () => {
    const stack = buildLevelStack(2.5, 50, 0.5);
    expect(stack.map((e) => e.level)).toEqual([2, 2.5]);
  });

  it('creates a metric reference group with build plate, test print line, grid, X/Y/Z axes, and US Quarter', () => {
    const axes = createReferenceAxes();
    expect(axes.children.length).toBe(5);
  });

  it('builds a sharp terraced mesh sitting on z=0 with dedicated outer rim and uniform layer heights', () => {
    const outer = {
      points: [
        [-2, -2] as [number, number],
        [2, -2] as [number, number],
        [2, 2] as [number, number],
        [-2, 2] as [number, number],
      ],
      closed: true,
    };
    const inner = {
      points: [
        [-1, -1] as [number, number],
        [1, -1] as [number, number],
        [1, 1] as [number, number],
        [-1, 1] as [number, number],
      ],
      closed: true,
    };
    // 2 levels + 1 dedicated outer rim = 3 rings -> z values at 0, 2, 4, 6 mm
    const geom = buildTerracedMeshGeometry(
      [
        { level: 2, contour: outer },
        { level: 3, contour: inner },
      ],
      2.0,
      10,
      0,
      2.0,
    );
    const pos = geom.getAttribute('position');
    expect(pos.count).toBeGreaterThan(0);

    const zValues = new Set<number>();
    let minZ = Infinity;
    for (let i = 0; i < pos.count; i++) {
      const z = Math.round(pos.getZ(i) * 1e5) / 1e5;
      zValues.add(z);
      minZ = Math.min(minZ, z);
    }
    expect(minZ).toBeCloseTo(0, 5);
    expect([...zValues].sort((a, b) => a - b)).toEqual([0, 2, 4, 6]);

    // Every triangle has identical vertex colors across its 3 corners (no interpolation)
    const col = geom.getAttribute('color');
    for (let i = 0; i < col.count; i += 3) {
      expect(col.getX(i)).toBeCloseTo(col.getX(i + 1), 6);
      expect(col.getX(i)).toBeCloseTo(col.getX(i + 2), 6);
    }
  });

  it('keeps the interior cutout open for Mandelbrot level stack 2..10', () => {
    const stack = buildLevelStack(10, 90, 1);
    expect(stack.map((e) => e.level)).toEqual([2, 3, 4, 5, 10]);

    const geom = buildTerracedMeshGeometry(stack, 2.0, 50, -0.5, 2.0);
    const pos = geom.getAttribute('position');

    // Complex (0, 0) maps to metric (x = 25, y = 0)
    const cx0 = 25;
    const cy0 = 0;
    const totalRings = stack.length + 1; // +1 for outer rim

    // No triangle on any terrace above the deepest level should cover the interior center (25, 0)
    for (let k = 0; k < totalRings - 1; k++) {
      const terraceZ = (totalRings - k) * 2.0;
      let centerCovered = false;
      for (let i = 0; i < pos.count; i += 3) {
        const z0 = pos.getZ(i);
        const z1 = pos.getZ(i + 1);
        const z2 = pos.getZ(i + 2);
        if (
          Math.abs(z0 - terraceZ) > 1e-4 ||
          Math.abs(z1 - terraceZ) > 1e-4 ||
          Math.abs(z2 - terraceZ) > 1e-4
        ) {
          continue;
        }
        const ax = pos.getX(i) - cx0, ay = pos.getY(i) - cy0;
        const bx = pos.getX(i + 1) - cx0, by = pos.getY(i + 1) - cy0;
        const cx = pos.getX(i + 2) - cx0, cy = pos.getY(i + 2) - cy0;
        const d1 = -ax * (by - ay) + ay * (bx - ax);
        const d2 = -bx * (cy - by) + by * (cx - bx);
        const d3 = -cx * (ay - cy) + cy * (ax - cx);
        const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
        const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
        if (!(hasNeg && hasPos)) {
          centerCovered = true;
          break;
        }
      }
      expect(centerCovered, `terrace k=${k} at z=${terraceZ} covered center`).toBe(false);
    }
  });

  it('exports a Z-up binary STL sitting on Z=0 for Bambu Studio', () => {
    const outer = {
      points: [
        [-2, -2] as [number, number],
        [2, -2] as [number, number],
        [2, 2] as [number, number],
        [-2, 2] as [number, number],
      ],
      closed: true,
    };
    const geom = buildTerracedMeshGeometry([{ level: 2, contour: outer }], 2.0, 10, 0, 2.0);
    const numTris = Math.floor(geom.getAttribute('position').count / 3);
    const buffer = geometryToBinarySTL(geom);

    expect(buffer.byteLength).toBe(84 + numTris * 50);
    const view = new DataView(buffer);
    expect(view.getUint32(80, true)).toBe(numTris);

    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let t = 0; t < numTris; t++) {
      const base = 84 + t * 50;
      for (const vOff of [12, 24, 36]) {
        const z = view.getFloat32(base + vOff + 8, true);
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
      }
    }
    expect(minZ).toBeCloseTo(0, 5);
    expect(maxZ).toBeCloseTo(4.0, 5);
  });

  it('produces a watertight manifold mesh with outward normals for level stack 2..25', () => {
    for (const maxLvl of [10, 25]) {
      const stack = buildLevelStack(maxLvl, 90, 1);
      const geom = buildTerracedMeshGeometry(stack, 2.0, 50, -0.5, 2.0);
      const pos = geom.getAttribute('position');

      const keyOf = (i: number): string =>
        `${Math.round(pos.getX(i) * 1e4)},${Math.round(pos.getY(i) * 1e4)},${Math.round(pos.getZ(i) * 1e4)}`;

      const halfEdges = new Map<string, number>();
      let signedVolume6 = 0;
      let upsideDownCapTris = 0;

      for (let i = 0; i < pos.count; i += 3) {
        const k0 = keyOf(i);
        const k1 = keyOf(i + 1);
        const k2 = keyOf(i + 2);
        if (k0 === k1 || k1 === k2 || k2 === k0) continue;

        for (const [a, b] of [
          [k0, k1],
          [k1, k2],
          [k2, k0],
        ]) {
          const he = `${a}->${b}`;
          halfEdges.set(he, (halfEdges.get(he) ?? 0) + 1);
        }

        const ax = pos.getX(i), ay = pos.getY(i), az = pos.getZ(i);
        const bx = pos.getX(i + 1), by = pos.getY(i + 1), bz = pos.getZ(i + 1);
        const cx = pos.getX(i + 2), cy = pos.getY(i + 2), cz = pos.getZ(i + 2);
        signedVolume6 +=
          ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);

        // Horizontal cap triangle check: top terraces (az > 0) must have normal.z > 0; base cap (az === 0) must have normal.z < 0
        if (Math.abs(az - bz) < 1e-5 && Math.abs(az - cz) < 1e-5) {
          const nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
          if ((az > 1e-4 && nz <= 0) || (az <= 1e-4 && nz >= 0)) {
            upsideDownCapTris++;
          }
        }
      }

      let unmatchedEdges = 0;
      let duplicateHalfEdges = 0;
      for (const [he, count] of halfEdges) {
        if (count > 1) duplicateHalfEdges += count - 1;
        const [a, b] = he.split('->');
        const revCount = halfEdges.get(`${b}->${a}`) ?? 0;
        if (revCount !== count) unmatchedEdges++;
      }

      expect(signedVolume6).toBeGreaterThan(0);
      expect(upsideDownCapTris, `lvl=${maxLvl} upsideDownCapTris`).toBe(0);
      expect(duplicateHalfEdges, `lvl=${maxLvl} duplicateHalfEdges`).toBe(0);
      expect(unmatchedEdges, `lvl=${maxLvl} unmatchedEdges`).toBe(0);
    }
  });

  it('colors 6-layer default stack (level 15 + outer rim) with green base, two black layers, then gray for the rest', () => {
    const stack = buildLevelStack(15, 90, 1);
    expect(stack.map((e) => e.level)).toEqual([2, 3, 4, 5, 15]);

    const geom = buildTerracedMeshGeometry(stack, 2.0, 50, -0.5, 2.0);
    const pos = geom.getAttribute('position');
    const col = geom.getAttribute('color');

    const colorAtZ = (targetZ: number): [number, number, number] => {
      for (let i = 0; i < pos.count; i += 3) {
        if (
          Math.abs(pos.getZ(i) - targetZ) < 1e-4 &&
          Math.abs(pos.getZ(i + 1) - targetZ) < 1e-4 &&
          Math.abs(pos.getZ(i + 2) - targetZ) < 1e-4
        ) {
          return [col.getX(i), col.getY(i), col.getZ(i)];
        }
      }
      throw new Error(`No horizontal cap found at z=${targetZ}`);
    };

    const expectedHexes = [
      0x22c55e, // z=2: green (base)
      0x1c1e22, // z=4: black
      0x1c1e22, // z=6: black
      0x717680, // z=8: gray
      0x717680, // z=10: gray
      0x717680, // z=12: gray (outer rim)
    ];
    const heights = [2, 4, 6, 8, 10, 12];
    for (let idx = 0; idx < heights.length; idx++) {
      const [r, g, b] = colorAtZ(heights[idx]);
      const exp = new Color(expectedHexes[idx]);
      expect(r).toBeCloseTo(exp.r, 4);
      expect(g).toBeCloseTo(exp.g, 4);
      expect(b).toBeCloseTo(exp.b, 4);
    }
  });
});
