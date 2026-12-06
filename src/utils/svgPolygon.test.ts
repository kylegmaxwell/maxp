import { describe, expect, it } from 'vitest';
import { svgPathToPolygons } from './svgPolygon';

describe('svgPathToPolygons', () => {
  it('samples, centers, flips Y, and scales a single SVG path to targetSizeMm', () => {
    const rings = svgPathToPolygons('M 0 0 L 100 0 L 100 50 L 0 50 Z', {
      targetSizeMm: 40,
    });
    expect(rings).toHaveLength(1);
    const ring = rings[0];
    expect(ring).toHaveLength(4);

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const [x, y] of ring) {
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
    expect(minX).toBeCloseTo(-20, 4);
    expect(maxX).toBeCloseTo(20, 4);
    expect(minY).toBeCloseTo(-10, 4);
    expect(maxY).toBeCloseTo(10, 4);
  });

  it('splits disjoint subpaths into separate rings for holes and curves', () => {
    const d =
      'M 0 0 C 50 0 100 50 100 100 L 0 100 Z M 20 40 L 40 40 L 40 60 L 20 60 Z';
    const rings = svgPathToPolygons(d, { targetSizeMm: 50 });
    expect(rings).toHaveLength(2);
    expect(rings[0].length).toBeGreaterThan(8);
    expect(rings[1]).toHaveLength(4);
  });
});
