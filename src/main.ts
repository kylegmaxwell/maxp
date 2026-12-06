import { GUI } from 'three/addons/libs/lil-gui.module.min.js';
import { BuddhabrotGrid } from './algorithms/buddhabrot';
import { MandelbrotGrid } from './algorithms/mandelbrot';
import {
  DEFAULT_PARAMS,
  MAX_ITER,
  MODES,
  VIEW3D_MODES,
  type AppParams,
  type Mode,
} from './config';
import { downloadGeometrySTL, type STLResult } from './utils/stl';
import { getLoadedManifold, getManifold } from './utils/manifold';
import { band3dBuilder } from './builders/band3dBuilder';
import { curves3dBuilder, mesh3dBuilder } from './builders/curve3dBuilder';
import type { FractalLevelParams } from './builders/levelStack';
import { lid3dBuilder, drawLidPreview2D, type LidParams } from './builders/lid3dBuilder';
import { revolve3dBuilder } from './builders/revolve3dBuilder';
import { GridView } from './views/gridView';
import { LevelView } from './views/levelView';
import { ParticleView } from './views/particleView';
import { LineTraceView, PathView, pixelToComplex } from './views/pathView';
import { PrintableScene } from './views/printableScene';
import type { Renderable } from './views/renderable';

// Values controlled by the GUI
const params: AppParams = { ...DEFAULT_PARAMS };

const canvas = document.getElementById('canvas') as HTMLCanvasElement;
const ctx = canvas.getContext('2d')!;
const canvas3d = document.getElementById('canvas3d') as HTMLCanvasElement;
const printableScene = new PrintableScene(canvas3d);

function getFractalLevelParams(): FractalLevelParams {
  return {
    level: trace instanceof LevelView ? trace.level : params.level,
    iter: trace instanceof LevelView ? trace.effectiveIter : params.iter,
    res: params.res,
  };
}

function getLidParams(): LidParams {
  return {
    innerDiameter: params.lidInnerDiameter,
    lipHeight: params.lidLipHeight,
  };
}
// Offscreen buffer holding the latest base fractal render so dragging the trace
// overlay composites at 60fps without re-running the underlying simulation.
const baseCanvas = document.createElement('canvas');
const baseCtx = baseCanvas.getContext('2d')!;

let renderer: Renderable;
let tracePoint: [number, number] | null = null;
let traceEnd: [number, number] | null = null;
let trace: PathView | LineTraceView | LevelView | null = null;

function isLineMode(mode: Mode): boolean {
  return mode === 'linebrot' || mode === 'vectorbrot';
}

function createTrace(width: number, height: number): PathView | LineTraceView | LevelView | null {
  if (isLineMode(params.mode)) {
    if (!tracePoint) return null;
    const end = traceEnd ?? tracePoint;
    return new LineTraceView(
      tracePoint[0],
      tracePoint[1],
      end[0],
      end[1],
      width,
      height,
      params.iter,
      params.traces,
    );
  }
  const steps = params.mode === 'partibrot' ? 10 : 1;
  if (tracePoint) {
    return new LevelView(
      tracePoint[0],
      tracePoint[1],
      width,
      height,
      params.iter,
      steps,
      undefined,
      params.res,
    );
  }
  if (params.level > 0) {
    return new LevelView(null, null, width, height, params.iter, steps, params.level, params.res);
  }
  return null;
}

function createRenderable(mode: Mode, size: number): Renderable {
  switch (mode) {
    case 'mandelbrot':
      return new GridView(new MandelbrotGrid(size, size), params.iter);
    case 'buddhabrot':
      return new GridView(new BuddhabrotGrid(size, size), params.iter);
    case 'partibrot':
      return new ParticleView(size, size, params.iter, 'dots');
    case 'linebrot':
      return new ParticleView(size, size, params.iter, 'trails');
    case 'vectorbrot':
      return new ParticleView(size, size, params.iter, 'vectors');
  }
}

function composeFrame(): void {
  if (params.view3d === 'lid') {
    const lid = getLidParams();
    drawLidPreview2D(ctx, canvas.width, canvas.height, lid);
    if (!getLoadedManifold()) {
      void getManifold().then(() => composeFrame());
      return;
    }
    const contentKey = `lid:${lid.innerDiameter}:${lid.lipHeight}`;
    printableScene.setContent(contentKey, () => lid3dBuilder.buildObjects(lid, params.wireframe));
  } else {
    ctx.drawImage(baseCanvas, 0, 0);
    if (trace) {
      trace.iter = params.iter;
      trace.render(ctx);
    }
    const fractal = getFractalLevelParams();
    const contentKey = `${params.view3d}:${fractal.level}:${fractal.iter}:${fractal.res}:${params.frontFace}`;
    printableScene.setContent(contentKey, () => {
      switch (params.view3d) {
        case 'curves':
          return curves3dBuilder.buildObjects(fractal);
        case 'bands':
          return band3dBuilder.buildObjects(fractal, params.wireframe);
        case 'revolve':
          return revolve3dBuilder.buildObjects(fractal, params.wireframe, params.frontFace);
        case 'mesh':
          return mesh3dBuilder.buildObjects(fractal, params.wireframe);
        case 'lid':
          return [];
      }
    });
  }
  const maxPeel = printableScene.getMaxPeel();
  peelController.max(maxPeel);
  if (params.peel > maxPeel) {
    params.peel = maxPeel;
    peelController.updateDisplay();
    printableScene.setPeel(params.peel);
  }
}

function renderFrame(): void {
  renderer.iter = params.iter;
  renderer.render(baseCtx);
  composeFrame();
}

/** Start over: new canvas size, new renderer, and a full render at `params.iter`. */
function rebuild(): void {
  const portrait = window.innerHeight > window.innerWidth;
  // Square 2D fractal canvas, with the 3D view filling the remaining height/width
  const size = portrait
    ? Math.floor(Math.min(window.innerWidth, window.innerHeight / 2))
    : Math.floor(Math.min(window.innerWidth / 2, window.innerHeight));
  const width3d = portrait ? window.innerWidth : window.innerWidth - size;
  const height3d = portrait ? window.innerHeight - size : window.innerHeight;

  canvas.width = size;
  canvas.height = size;
  baseCanvas.width = size;
  baseCanvas.height = size;
  printableScene.setSize(width3d, height3d);

  // Linebrot fades what is already on the canvas, so give it a black backdrop
  baseCtx.fillStyle = '#000';
  baseCtx.fillRect(0, 0, size, size);

  renderer = createRenderable(params.mode, size);
  trace = createTrace(size, size);
  renderFrame();
}

/**
 * Advance one iteration on the existing renderer (cheap for the modes that keep state).
 * @returns whether there are more iterations to go
 */
function stepIter(): boolean {
  if (params.iter >= MAX_ITER) return false;
  params.iter++;
  renderFrame();
  iterController.updateDisplay();
  return params.iter < MAX_ITER;
}

// Playback: the loop only exists while playing, so nothing runs when idle
let rafId: number | null = null;
let lastTick = 0;

function loop(now: number): void {
  rafId = requestAnimationFrame(loop);
  if (now - lastTick < 1000 / params.fps) return;
  lastTick = now;
  if (!stepIter()) pause();
}

function play(): void {
  if (params.iter >= MAX_ITER) {
    pause(); // nothing left to play
    return;
  }
  params.play = true;
  playController.updateDisplay();
  if (rafId === null) {
    lastTick = 0;
    rafId = requestAnimationFrame(loop);
  }
}

function pause(): void {
  if (rafId !== null) {
    cancelAnimationFrame(rafId);
    rafId = null;
  }
  params.play = false;
  playController.updateDisplay();
}

const gui = new GUI({ title: 'Experiments' });
gui.domElement.style.left = '50%';
gui.domElement.style.right = 'auto';
gui.domElement.style.transform = 'translateX(-50%)';
gui.close();
gui.add(params, 'mode', [...MODES]).onChange(() => {
  syncGuiVisibility();
  rebuild();
});
// Setting the iteration directly re-simulates from the start at that value
const iterController = gui.add(params, 'iter', 1, MAX_ITER, 1).onFinishChange(rebuild);
const levelController = gui.add(params, 'level', 0, MAX_ITER / 10, 1).onChange((n: number) => {
  tracePoint = null;
  traceEnd = null;
  trace = !isLineMode(params.mode) && n > 0 ? createTrace(canvas.width, canvas.height) : null;
  composeFrame();
});
gui.add(params, 'res', 0.5, 4, 0.5).onChange(() => {
  trace = createTrace(canvas.width, canvas.height);
  composeFrame();
});
const tracesController = gui.add(params, 'traces', 1, 50, 1).onChange(() => {
  trace = createTrace(canvas.width, canvas.height);
  composeFrame();
});
gui.add(
  {
    clearTrace: () => {
      tracePoint = null;
      traceEnd = null;
      trace = null;
      params.level = 0;
      levelController.updateDisplay();
      composeFrame();
    },
  },
  'clearTrace',
);

const folder3d = gui.addFolder('3D');
folder3d.add(params, 'view3d', [...VIEW3D_MODES]).onChange(() => {
  syncGuiVisibility();
  composeFrame();
});
const wireframeController = folder3d
  .add(params, 'wireframe')
  .onChange((on: boolean) => printableScene.setWireframe(on));
const frontFaceController = folder3d.add(params, 'frontFace').onChange(composeFrame);
const peelController = folder3d
  .add(params, 'peel', 0, 2, 1)
  .onChange((n: number) => printableScene.setPeel(n));
const lidFolder = folder3d.addFolder('Lid');
lidFolder.add(params, 'lidInnerDiameter', 40, 120, 0.5).name('innerDiameter (mm)').onChange(composeFrame);
lidFolder.add(params, 'lidLipHeight', 4, 25, 0.5).name('lipHeight (mm)').onChange(composeFrame);
const exportSTLController = folder3d.add(
  {
    exportSTL: () => {
      const fractal = getFractalLevelParams();
      let stl: STLResult | null = null;
      let filename = '';
      switch (params.view3d) {
        case 'bands':
          stl = band3dBuilder.buildSTLGeometry(fractal, params.peel);
          break;
        case 'revolve':
          stl = revolve3dBuilder.buildSTLGeometry(fractal, params.frontFace, params.peel);
          break;
        case 'mesh':
          stl = mesh3dBuilder.buildSTLGeometry(fractal, params.peel);
          break;
        case 'lid':
          stl = lid3dBuilder.buildSTLGeometry(getLidParams());
          filename = stl ? `${stl.filenamePrefix}.stl` : '';
          break;
        case 'curves':
          break;
      }
      if (!stl) return;
      downloadGeometrySTL(
        stl.geometry,
        filename || `${stl.filenamePrefix}-L${Math.round(fractal.level)}.stl`,
        stl.header,
      );
      stl.geometry.dispose();
    },
  },
  'exportSTL',
);

const playbackFolder = gui.addFolder('Playback').close();
const playController = playbackFolder
  .add(params, 'play')
  .onChange((on: boolean) => (on ? play() : pause()));
playbackFolder.add(
  {
    step: () => {
      pause();
      stepIter();
    },
  },
  'step',
);
playbackFolder.add(params, 'fps', 1, 60, 1);

function syncGuiVisibility(): void {
  const lineMode = isLineMode(params.mode);
  levelController.show(!lineMode);
  tracesController.show(lineMode);

  const hasMesh = params.view3d !== 'curves';
  wireframeController.show(hasMesh);
  frontFaceController.show(params.view3d === 'revolve');
  exportSTLController.show(hasMesh);
  peelController.show(params.view3d === 'curves' || params.view3d === 'bands' || params.view3d === 'revolve');
  lidFolder.show(params.view3d === 'lid');
}

syncGuiVisibility();

let dragging = false;

function applyTrace(): void {
  trace = createTrace(canvas.width, canvas.height);
  if (trace instanceof LevelView) {
    params.level = Math.round(trace.level);
    levelController.updateDisplay();
  }
  composeFrame();
}

canvas.addEventListener('pointerdown', (e: PointerEvent) => {
  if (e.button !== 0) return;
  dragging = true;
  canvas.setPointerCapture(e.pointerId);
  const pt = pixelToComplex(e.offsetX, e.offsetY, canvas.width, canvas.height);
  tracePoint = pt;
  traceEnd = isLineMode(params.mode) ? pt : null;
  applyTrace();
});

canvas.addEventListener('pointermove', (e: PointerEvent) => {
  if (!dragging) return;
  const pt = pixelToComplex(e.offsetX, e.offsetY, canvas.width, canvas.height);
  if (isLineMode(params.mode)) {
    traceEnd = pt;
  } else {
    tracePoint = pt;
  }
  applyTrace();
});

canvas.addEventListener('pointerup', () => {
  dragging = false;
});

canvas.addEventListener('pointercancel', () => {
  dragging = false;
});

canvas.addEventListener('contextmenu', (e: MouseEvent) => {
  e.preventDefault();
  if (!trace) return;
  tracePoint = null;
  traceEnd = null;
  trace = null;
  params.level = 0;
  levelController.updateDisplay();
  composeFrame();
});

window.addEventListener('keydown', (e: KeyboardEvent) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const tag = (e.target as HTMLElement | null)?.tagName;
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
  if (e.key.toLowerCase() === 'w') {
    params.wireframe = !params.wireframe;
    wireframeController.updateDisplay();
    printableScene.setWireframe(params.wireframe);
  }
});

window.addEventListener('resize', rebuild);
rebuild();
