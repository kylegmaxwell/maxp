import { Color } from 'three';
import { describe, expect, it } from 'vitest';
import { buildContourBandsGeometry } from './band3dBuilder';
import { buildLevelStack } from './levelStack';

describe('band3dBuilder', () => {
  it('builds flat single-slice extruded contour bands on y=0..bandHeight with distinct level colors', () => {
    const outer = {
      points: [
        [-2, -2] as [number, number],
        [2, -2] as [number, number],
        [2, 2] as [number, number],
        [-2, 2] as [number, number],
      ],
      closed: true,
    };
    const middle = {
      points: [
        [-1.5, -1.5] as [number, number],
        [1.5, -1.5] as [number, number],
        [1.5, 1.5] as [number, number],
        [-1.5, 1.5] as [number, number],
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

    const geom = buildContourBandsGeometry(
      [
        { level: 2, contour: outer },
        { level: 3, contour: middle },
        { level: 4, contour: inner },
      ],
      2.0,
      10,
      0,
      1.0,
    );
    const pos = geom.getAttribute('position');
    expect(pos.count).toBeGreaterThan(0);

    const zValues = new Set<number>();
    for (let i = 0; i < pos.count; i++) {
      zValues.add(Math.round(pos.getZ(i) * 1e5) / 1e5);
    }
    expect([...zValues].sort((a, b) => a - b)).toEqual([0, 2]);

    // Colors match mesh (innermost=green, outward=black, gray) while skipping the
    // smaller-iteration black band (middle, layerIndex=2)
    const col = geom.getAttribute('color');
    const seenColors = new Set<string>();
    for (let i = 0; i < col.count; i += 3) {
      expect(col.getX(i)).toBeCloseTo(col.getX(i + 1), 6);
      expect(col.getX(i)).toBeCloseTo(col.getX(i + 2), 6);
      seenColors.add(
        `${Math.round(col.getX(i) * 255)},${Math.round(col.getY(i) * 255)},${Math.round(col.getZ(i) * 255)}`,
      );
    }
    expect(seenColors.size).toBe(2);
    for (const hex of [0x22c55e, 0x1c1e22]) {
      const c = new Color(hex);
      expect(
        seenColors.has(
          `${Math.round(c.r * 255)},${Math.round(c.g * 255)},${Math.round(c.b * 255)}`,
        ),
      ).toBe(true);
    }
  });

  it('produces watertight manifold contour bands with outward normals for level stack 2..25', () => {
    for (const maxLvl of [10, 25]) {
      const stack = buildLevelStack(maxLvl, 90, 1);
      const geom = buildContourBandsGeometry(stack, 2.0, 50, -0.5, 1.0);
      const pos = geom.getAttribute('position');
      expect(pos.count).toBeGreaterThan(0);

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
});
