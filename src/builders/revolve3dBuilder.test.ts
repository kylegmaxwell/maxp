import { describe, expect, it } from 'vitest';
import { buildLevelStack } from './levelStack';
import { buildRevolveShellsGeometry } from './revolve3dBuilder';

function checkManifold(geom: ReturnType<typeof buildRevolveShellsGeometry>): {
  signedVolume6: number;
  unmatchedEdges: number;
  duplicateHalfEdges: number;
  minZ: number;
} {
  const pos = geom.getAttribute('position');
  const keyOf = (i: number): string =>
    `${Math.round(pos.getX(i) * 1e4)},${Math.round(pos.getY(i) * 1e4)},${Math.round(pos.getZ(i) * 1e4)}`;

  const halfEdges = new Map<string, number>();
  let signedVolume6 = 0;
  let minZ = Infinity;

  for (let i = 0; i < pos.count; i++) {
    minZ = Math.min(minZ, pos.getZ(i));
  }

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
  }

  let unmatchedEdges = 0;
  let duplicateHalfEdges = 0;
  for (const [he, count] of halfEdges) {
    if (count > 1) duplicateHalfEdges += count - 1;
    const [a, b] = he.split('->');
    const revCount = halfEdges.get(`${b}->${a}`) ?? 0;
    if (revCount !== count) unmatchedEdges++;
  }

  return { signedVolume6, unmatchedEdges, duplicateHalfEdges, minZ };
}

describe('revolve3dBuilder', () => {
  it('builds a watertight 360-degree thin-walled shell sitting on z=0', () => {
    const box = {
      points: [
        [-1, -1] as [number, number],
        [1, -1] as [number, number],
        [1, 1] as [number, number],
        [-1, 1] as [number, number],
      ],
      closed: true,
    };

    const geom = buildRevolveShellsGeometry([{ level: 2, contour: box }], 10, 0, 1.0, 24);
    expect(geom.getAttribute('position').count).toBeGreaterThan(0);

    const { signedVolume6, unmatchedEdges, duplicateHalfEdges, minZ } = checkManifold(geom);
    expect(minZ).toBeCloseTo(0, 3);
    expect(signedVolume6).toBeGreaterThan(0);
    expect(duplicateHalfEdges).toBe(0);
    expect(unmatchedEdges).toBe(0);

    // Front half (frontFace = true) is also watertight manifold sitting on z = 0
    const frontGeom = buildRevolveShellsGeometry([{ level: 2, contour: box }], 10, 0, 1.0, 24, true);
    const frontCheck = checkManifold(frontGeom);
    expect(frontCheck.minZ).toBeCloseTo(0, 3);
    expect(frontCheck.signedVolume6).toBeGreaterThan(0);
    expect(frontCheck.duplicateHalfEdges).toBe(0);
    expect(frontCheck.unmatchedEdges).toBe(0);
  });

  it('produces watertight manifold nested revolution shells for level stack 2..25', () => {
    for (const maxLvl of [10, 25]) {
      const stack = buildLevelStack(maxLvl, 90, 1);
      const geom = buildRevolveShellsGeometry(stack, 50, -0.5, 1.0, 12);
      expect(geom.getAttribute('position').count).toBeGreaterThan(0);

      const { signedVolume6, unmatchedEdges, duplicateHalfEdges, minZ } = checkManifold(geom);
      expect(minZ).toBeCloseTo(0, 2);
      expect(signedVolume6).toBeGreaterThan(0);
      expect(duplicateHalfEdges, `lvl=${maxLvl} duplicateHalfEdges`).toBe(0);
      expect(unmatchedEdges, `lvl=${maxLvl} unmatchedEdges`).toBe(0);
    }
  });

  it('gives the innermost green shell stair-step locking cuts and preserves its position when peeled', () => {
    const stack = buildLevelStack(15, 90, 1);
    const full = buildRevolveShellsGeometry(stack, 50, -0.5, 1.0, 12, false, 0);
    const greenOnly = buildRevolveShellsGeometry(stack, 50, -0.5, 1.0, 12, false, 2);

    const fullCheck = checkManifold(full);
    const greenCheck = checkManifold(greenOnly);

    // Full stack sits on z=0; peeled green shell stays elevated inside its nested position
    expect(fullCheck.minZ).toBeCloseTo(0, 2);
    expect(greenCheck.minZ).toBeGreaterThan(2.0);
    expect(greenCheck.duplicateHalfEdges).toBe(0);
    expect(greenCheck.unmatchedEdges).toBe(0);

    // Verify green shell has stair-step locking cuts (y goes negative toward -Y camera on stepped plateaus)
    const pos = greenOnly.getAttribute('position');
    let minY = Infinity;
    let greenMaxZ = -Infinity;
    for (let i = 0; i < pos.count; i++) {
      minY = Math.min(minY, pos.getY(i));
      greenMaxZ = Math.max(greenMaxZ, pos.getZ(i));
    }
    expect(minY).toBeLessThan(-1.0);

    // Top pivot spikes nest strictly inside each outer layer with clearance
    const fullPos = full.getAttribute('position');
    let fullMaxZ = -Infinity;
    for (let i = 0; i < fullPos.count; i++) {
      fullMaxZ = Math.max(fullMaxZ, fullPos.getZ(i));
    }
    expect(greenMaxZ).toBeLessThan(fullMaxZ - 2.0);
  });
});
