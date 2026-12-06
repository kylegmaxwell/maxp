import { BufferAttribute, BufferGeometry, Color, ShapeUtils } from 'three';
import { PRINT_PREVIEW_PALETTE } from '../config';
import {
  addCap,
  addWall,
  expandContourOutward,
  extractCleanLevelIslands,
} from '../utils/contours';
import {
  buildColoredGeometry,
  CENTER_RE,
  createPrintMesh,
  DEFAULT_LAYER_HEIGHT,
  MM_PER_UNIT,
} from '../views/printableScene';
import type { STLResult } from '../utils/stl';
import {
  buildFractalStack,
  type FractalLevelParams,
  type LevelCurveEntry,
} from './levelStack';

/** Default horizontal thickness in mm for each extruded contour band in `bands` mode. */
export const DEFAULT_BAND_THICKNESS_MM = 1.0;

/**
 * Build a flat single-slice Z-up 3D mesh in millimeters (`1 unit = 1 mm`) sitting on `z = 0`:
 * each contour island at every level is extruded into a thin closed band of horizontal
 * width `bandThicknessMm` and height `bandHeight`, all nested on `z in [0, bandHeight]`.
 */
export function buildContourBandsGeometry(
  entries: ReadonlyArray<LevelCurveEntry>,
  bandHeight = DEFAULT_LAYER_HEIGHT,
  mmPerUnit = MM_PER_UNIT,
  centerRe = CENTER_RE,
  bandThicknessMm = DEFAULT_BAND_THICKNESS_MM,
): BufferGeometry {
  const positions: number[] = [];
  const colors: number[] = [];
  if (entries.length === 0) {
    const empty = new BufferGeometry();
    empty.setAttribute('position', new BufferAttribute(new Float32Array(0), 3));
    return empty;
  }

  const levelIslands = extractCleanLevelIslands(entries, mmPerUnit, centerRe);
  const palette = [...new Set(PRINT_PREVIEW_PALETTE)];
  let visibleIndex = 0;

  for (let i = entries.length - 1; i >= 0; i--) {
    const layerIndex = entries.length - 1 - i;
    // Skip the outer black band (smaller escape iterations, layerIndex=2) to avoid overlap
    if (layerIndex === 2) continue;
    const islands = levelIslands[i];
    if (islands.length === 0) continue;
    const c = new Color(palette[visibleIndex % palette.length]);
    const rgb: [number, number, number] = [c.r, c.g, c.b];
    visibleIndex++;

    for (const pts of islands) {
      const ccwInner = ShapeUtils.isClockWise(pts) ? [...pts].reverse() : pts;
      const outer = expandContourOutward(ccwInner, bandThicknessMm);
      const ccwOuter = ShapeUtils.isClockWise(outer) ? [...outer].reverse() : outer;
      if (ccwOuter.length < 3 || ccwInner.length < 3) continue;

      addCap(positions, colors, ccwOuter, [ccwInner], bandHeight, rgb, true);
      addCap(positions, colors, ccwOuter, [ccwInner], 0, rgb, false);
      addWall(positions, colors, ccwOuter, bandHeight, 0, rgb, false);
      addWall(positions, colors, ccwInner, bandHeight, 0, rgb, true);
    }
  }

  return buildColoredGeometry(positions, colors);
}

/** Builder for flat, nested contour bands (`bands` mode). */
export const band3dBuilder = {
  buildObjects(fractal: FractalLevelParams, wireframe: boolean) {
    const entries = buildFractalStack(fractal);
    if (entries.length === 0) return [];
    const levelIslands = extractCleanLevelIslands(entries, MM_PER_UNIT, CENTER_RE);
    const palette = [...new Set(PRINT_PREVIEW_PALETTE)];
    const visibleLayers: Array<{ islands: typeof levelIslands[number]; rgb: [number, number, number] }> = [];

    for (let i = entries.length - 1; i >= 0; i--) {
      const layerIndex = entries.length - 1 - i;
      if (layerIndex === 2) continue;
      const islands = levelIslands[i];
      if (islands.length === 0) continue;
      const c = new Color(palette[visibleLayers.length % palette.length]);
      visibleLayers.push({ islands, rgb: [c.r, c.g, c.b] });
    }

    const total = visibleLayers.length;
    return visibleLayers.map((layer, idx) => {
      const positions: number[] = [];
      const colors: number[] = [];
      for (const pts of layer.islands) {
        const ccwInner = ShapeUtils.isClockWise(pts) ? [...pts].reverse() : pts;
        const outer = expandContourOutward(ccwInner, DEFAULT_BAND_THICKNESS_MM);
        const ccwOuter = ShapeUtils.isClockWise(outer) ? [...outer].reverse() : outer;
        if (ccwOuter.length < 3 || ccwInner.length < 3) continue;
        addCap(positions, colors, ccwOuter, [ccwInner], DEFAULT_LAYER_HEIGHT, layer.rgb, true);
        addCap(positions, colors, ccwOuter, [ccwInner], 0, layer.rgb, false);
        addWall(positions, colors, ccwOuter, DEFAULT_LAYER_HEIGHT, 0, layer.rgb, false);
        addWall(positions, colors, ccwInner, DEFAULT_LAYER_HEIGHT, 0, layer.rgb, true);
      }
      const mesh = createPrintMesh(buildColoredGeometry(positions, colors), wireframe);
      mesh.userData.peelOrder = total - 1 - idx;
      return mesh;
    });
  },
  buildSTLGeometry(fractal: FractalLevelParams, peel = 0): STLResult | null {
    const entries = buildFractalStack(fractal, peel);
    if (entries.length === 0) return null;
    return {
      geometry: buildContourBandsGeometry(entries),
      filenamePrefix: 'mandelbrot-bands',
      header: 'Mandelbrot Contour Bands (mm)',
    };
  },
};
