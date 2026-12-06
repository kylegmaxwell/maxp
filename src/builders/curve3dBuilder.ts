import {
  BufferAttribute,
  BufferGeometry,
  Line,
  LineBasicMaterial,
  LineLoop,
  Object3D,
  ShapeUtils,
  Vector2,
} from 'three';
import { VIEW3D_MODES, type View3DMode } from '../config';
import {
  addCap,
  addWall,
  contourLevelColor,
  contourToPositions,
  expandContourOutward,
  extractCleanLevelIslands,
  levelToDepth,
  pointInPoly,
  printPaletteColor,
} from '../utils/contours';
import { geometryToBinarySTL, type STLResult } from '../utils/stl';
import {
  BUILD_PLATE_SIZE_MM,
  CENTER_RE,
  DEFAULT_AXIS_HEIGHT,
  DEFAULT_BASE_HEIGHT,
  DEFAULT_LAYER_HEIGHT,
  MM_PER_UNIT,
  OUTER_RIM_OFFSET_MM,
  QUARTER_RADIUS_MM,
  QUARTER_THICKNESS_MM,
  buildColoredGeometry,
  createPrintMesh,
  createReferenceAxes,
} from '../views/printableScene';
import {
  buildFractalStack,
  buildLevelStack,
  type FractalLevelParams,
  type LevelCurveEntry,
} from './levelStack';

export {
  BUILD_PLATE_SIZE_MM,
  CENTER_RE,
  DEFAULT_AXIS_HEIGHT,
  DEFAULT_BASE_HEIGHT,
  DEFAULT_LAYER_HEIGHT,
  MM_PER_UNIT,
  OUTER_RIM_OFFSET_MM,
  QUARTER_RADIUS_MM,
  QUARTER_THICKNESS_MM,
  VIEW3D_MODES,
  buildLevelStack,
  contourToPositions,
  createReferenceAxes,
  expandContourOutward,
  geometryToBinarySTL,
  levelToDepth,
  type LevelCurveEntry,
  type View3DMode,
};

/**
 * Build a sharp terraced Z-up 3D mesh in millimeters (`1 unit = 1 mm`) sitting on `z = 0`:
 * - Prepends a dedicated outer rim shell expanded outward by `outerRimOffsetMm` (`2.0 mm`)
 *   around the outermost level.
 * - Mathematical levels `2 .. maxLevel` step downward by `heightScale` (`2.0 mm`) per layer,
 *   with a `heightScale` solid floor sitting directly on the `z = 0` build plate.
 * - Layers are colored from bottom (base) to top for 4-color print preview:
 *   base green, then black, then gray, then white.
 */
export function buildTerracedMeshGeometry(
  entries: ReadonlyArray<LevelCurveEntry>,
  heightScale = DEFAULT_LAYER_HEIGHT,
  mmPerUnit = MM_PER_UNIT,
  centerRe = CENTER_RE,
  outerRimOffsetMm = OUTER_RIM_OFFSET_MM,
): BufferGeometry {
  const positions: number[] = [];
  const colors: number[] = [];
  if (entries.length === 0) {
    const empty = new BufferGeometry();
    empty.setAttribute('position', new BufferAttribute(new Float32Array(0), 3));
    return empty;
  }

  const levelIslands = extractCleanLevelIslands(entries, mmPerUnit, centerRe);

  const rawRings: Vector2[][][] = [];
  if (outerRimOffsetMm > 0 && levelIslands[0].length > 0) {
    rawRings.push([expandContourOutward(levelIslands[0][0], outerRimOffsetMm)]);
  }
  for (const islands of levelIslands) {
    if (islands.length > 0) {
      rawRings.push(islands);
    }
  }

  const totalLayers = rawRings.length;
  // Dish sits directly on z = 0: deepest floor is at z = heightScale, top rim at z = totalLayers * heightScale
  const rings = rawRings.map((islands, idx) => ({
    z: (totalLayers - idx) * heightScale,
    islands,
    rgb: printPaletteColor(totalLayers - 1 - idx),
  }));

  for (let k = 0; k < rings.length - 1; k++) {
    const curr = rings[k];
    const next = rings[k + 1];
    for (const outer of curr.islands) {
      const holes = next.islands.filter((hole) => {
        // Test interior points (including centroid / sample points) so boundary touch at (-2, 0) doesn't miss
        let insideCount = 0;
        const step = Math.max(1, Math.floor(hole.length / 8));
        let tested = 0;
        for (let i = 0; i < hole.length; i += step) {
          tested++;
          if (pointInPoly(hole[i], outer)) insideCount++;
        }
        return insideCount > tested / 2;
      });
      addCap(positions, colors, outer, holes, curr.z, curr.rgb, true);
      for (const hole of holes) {
        const ccwHole = ShapeUtils.isClockWise(hole) ? [...hole].reverse() : hole;
        addWall(positions, colors, ccwHole, curr.z, next.z, curr.rgb, true);
      }
    }
  }

  // Deepest contour islands are capped flat at their own height (no extra double-drop)
  const deepest = rings[rings.length - 1];
  for (const island of deepest.islands) {
    addCap(positions, colors, island, [], deepest.z, deepest.rgb, true);
  }

  // Outer wall subdivided at every layer height plus one solid floor step below deepest.z
  const rawOutermost = rings[0]?.islands[0];
  const outermost =
    rawOutermost && ShapeUtils.isClockWise(rawOutermost)
      ? [...rawOutermost].reverse()
      : rawOutermost;
  const dishBaseZ = deepest.z - heightScale;
  if (outermost && outermost.length >= 3) {
    const outerSlices: Array<{ z: number; rgb: [number, number, number] }> = rings.map((r) => ({
      z: r.z,
      rgb: r.rgb,
    }));
    outerSlices.push({ z: dishBaseZ, rgb: deepest.rgb });

    for (let s = 0; s < outerSlices.length - 1; s++) {
      const top = outerSlices[s];
      const bot = outerSlices[s + 1];
      addWall(positions, colors, outermost, top.z, bot.z, top.rgb, false);
    }
    addCap(positions, colors, outermost, [], dishBaseZ, deepest.rgb, false);
  }

  return buildColoredGeometry(positions, colors);
}

/** Builder for the terraced soap-dish mesh (`mesh` mode). */
export const mesh3dBuilder = {
  buildObjects(fractal: FractalLevelParams, wireframe: boolean): Object3D[] {
    const entries = buildFractalStack(fractal);
    if (entries.length === 0) return [];
    return [createPrintMesh(buildTerracedMeshGeometry(entries), wireframe)];
  },
  buildSTLGeometry(fractal: FractalLevelParams, peel = 0): STLResult | null {
    const entries = buildFractalStack(fractal, peel);
    if (entries.length === 0) return null;
    return {
      geometry: buildTerracedMeshGeometry(entries),
      filenamePrefix: 'mandelbrot-dish',
    };
  },
};

/** Builder for stacked 3D level-set curves (`curves` mode). */
export const curves3dBuilder = {
  buildObjects(fractal: FractalLevelParams): Object3D[] {
    const entries = buildFractalStack(fractal);
    const objects: Object3D[] = [];
    const topLevel = entries.length > 0 ? entries[entries.length - 1].level : 0;

    for (let i = 0; i < entries.length; i++) {
      const { level, contour } = entries[i];
      const positions = contourToPositions(contour, level);
      const geometry = new BufferGeometry();
      geometry.setAttribute('position', new BufferAttribute(positions, 3));

      const isTop = i === entries.length - 1;
      const color = contourLevelColor(level, i, entries.length, topLevel);
      const material = new LineBasicMaterial({
        color,
        transparent: !isTop,
        opacity: isTop ? 1.0 : 0.75,
      });

      const line = contour.closed ? new LineLoop(geometry, material) : new Line(geometry, material);
      line.userData.peelOrder = i;
      objects.push(line);
    }

    return objects;
  },
};
