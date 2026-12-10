export const MODES = [
  'mandelbrot-mesh',
  'mandelbrot-revolve',
  'mandelbrot-bands',
  'mandelbrot-curves',
  'buddhabrot',
  'partibrot',
  'linebrot',
  'vectorbrot',
  'lid',
  'clip',
] as const;
export type Mode = (typeof MODES)[number];

/** Playback stops when the iteration count reaches this. */
export const MAX_ITER = 500;

export interface AppParams {
  mode: Mode;
  wireframe: boolean;
  frontFace: boolean;
  peel: number;
  lidInnerDiameter: number;
  lidLipHeight: number;
  clipExtrudeDepth: number;
  clipBoxWidth: number;
  clipSlotWidth: number;
  clipCrossWidth: number;
  clipClearance: number;
  iter: number;
  level: number;
  res: number;
  traces: number;
  fps: number;
  play: boolean;
}

/** Initial GUI and render state. */
export const DEFAULT_PARAMS: AppParams = {
  mode: 'clip',
  wireframe: false,
  frontFace: false,
  peel: 0,
  lidInnerDiameter: 75.5,
  lidLipHeight: 10,
  clipExtrudeDepth: 25.0,
  clipBoxWidth: 23.5,
  clipSlotWidth: 1.7,
  clipCrossWidth: 8.0,
  clipClearance: 0.2,
  iter: 90,
  level: 15,
  res: 1,
  traces: 10,
  fps: 10,
  play: false,
};

/** 3D print-preview filament palette ordered from base (bottom) upward: green, black, black, then gray for the rest. */
export const PRINT_PREVIEW_PALETTE = [0x22c55e, 0x1c1e22, 0x1c1e22, 0x717680] as const;
