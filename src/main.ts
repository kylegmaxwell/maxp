import { GUI } from 'three/addons/libs/lil-gui.module.min.js';
import { BuddhabrotGrid } from './algorithms/buddhabrot';
import { MandelbrotGrid } from './algorithms/mandelbrot';
import {
  DEFAULT_PARAMS,
  FRACTAL_MODES,
  MAX_ITER,
  type AppParams,
} from './config';
import { downloadGeometrySTL, type STLResult } from './utils/stl';
import { getLoadedManifold, getManifold } from './utils/manifold';
import { band3dBuilder } from './builders/band3dBuilder';
import { curves3dBuilder, mesh3dBuilder } from './builders/curve3dBuilder';
import type { FractalLevelParams } from './builders/levelStack';
import { createDefaultPluginParams, type ModelParams } from './plugins/modelPlugin';
import { getModelPlugin, MODEL_PLUGINS } from './plugins/registry';
import { revolve3dBuilder } from './builders/revolve3dBuilder';
import { GridView } from './views/gridView';
import { LevelView } from './views/levelView';
import { ParticleView } from './views/particleView';
import { LineTraceView, PathView, pixelToComplex } from './views/pathView';
import { load, save } from './storage';
import { PrintableScene, type CameraState } from './views/printableScene';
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

const pluginParams = new Map<string, ModelParams>(
  MODEL_PLUGINS.map((plugin) => [plugin.id, createDefaultPluginParams(plugin)]),
);
const allModes = [...FRACTAL_MODES, ...MODEL_PLUGINS.map((plugin) => plugin.id)];

function isValidVec3(v: unknown): v is [number, number, number] {
  return (
    Array.isArray(v) &&
    v.length === 3 &&
    v.every((n) => typeof n === 'number' && Number.isFinite(n))
  );
}

const savedMode = load<string>('mode');
if (savedMode && allModes.includes(savedMode)) {
  params.mode = savedMode;
}

const savedCamera = load<CameraState>('camera');
if (savedCamera && isValidVec3(savedCamera.position) && isValidVec3(savedCamera.target)) {
  if (typeof savedCamera.ortho === 'boolean') {
    params.ortho = savedCamera.ortho;
  }
  printableScene.setCameraState(savedCamera);
}

printableScene.controls.addEventListener('end', () => {
  save('camera', printableScene.getCameraState());
});
// Offscreen buffer holding the latest base fractal render so dragging the trace
// overlay composites at 60fps without re-running the underlying simulation.
const baseCanvas = document.createElement('canvas');
const baseCtx = baseCanvas.getContext('2d')!;

let renderer: Renderable | null = null;
let tracePoint: [number, number] | null = null;
let traceEnd: [number, number] | null = null;
let trace: PathView | LineTraceView | LevelView | null = null;

function isMandelbrotMode(mode: string): boolean {
  return (
    mode === 'mandelbrot-mesh' ||
    mode === 'mandelbrot-revolve' ||
    mode === 'mandelbrot-bands' ||
    mode === 'mandelbrot-curves'
  );
}

function isStatic3DMode(mode: string): boolean {
  return getModelPlugin(mode) !== undefined;
}

function has3DView(mode: string): boolean {
  return isStatic3DMode(mode) || isMandelbrotMode(mode);
}

function isLineMode(mode: string): boolean {
  return mode === 'linebrot' || mode === 'vectorbrot';
}

function createTrace(width: number, height: number): PathView | LineTraceView | LevelView | null {
  if (isStatic3DMode(params.mode)) return null;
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

function createRenderable(mode: string, size: number): Renderable | null {
  if (isStatic3DMode(mode)) return null;
  switch (mode) {
    case 'mandelbrot-mesh':
    case 'mandelbrot-revolve':
    case 'mandelbrot-bands':
    case 'mandelbrot-curves':
      return new GridView(new MandelbrotGrid(size, size), params.iter);
    case 'buddhabrot':
      return new GridView(new BuddhabrotGrid(size, size), params.iter);
    case 'partibrot':
      return new ParticleView(size, size, params.iter, 'dots');
    case 'linebrot':
      return new ParticleView(size, size, params.iter, 'trails');
    case 'vectorbrot':
      return new ParticleView(size, size, params.iter, 'vectors');
    default:
      return null;
  }
}

function composeFrame(): void {
  const plugin = getModelPlugin(params.mode);
  if (plugin) {
    const p = pluginParams.get(plugin.id)!;
    if (plugin.drawPreview2D) {
      plugin.drawPreview2D(ctx, canvas.width, canvas.height, p);
    } else {
      ctx.fillStyle = '#0f1115';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
    if (!getLoadedManifold()) {
      void getManifold().then(() => composeFrame());
      return;
    }
    const contentKey = plugin.contentKey
      ? plugin.contentKey(p)
      : `${plugin.id}:${JSON.stringify(p)}`;
    printableScene.setContent(contentKey, () => plugin.buildObjects(p, params.wireframe));
  } else {
    ctx.drawImage(baseCanvas, 0, 0);
    if (trace) {
      trace.iter = params.iter;
      trace.render(ctx);
    }
    if (isMandelbrotMode(params.mode)) {
      const fractal = getFractalLevelParams();
      const contentKey = `${params.mode}:${fractal.level}:${fractal.iter}:${fractal.res}:${params.frontFace}`;
      printableScene.setContent(contentKey, () => {
        switch (params.mode) {
          case 'mandelbrot-curves':
            return curves3dBuilder.buildObjects(fractal);
          case 'mandelbrot-bands':
            return band3dBuilder.buildObjects(fractal, params.wireframe);
          case 'mandelbrot-revolve':
            return revolve3dBuilder.buildObjects(fractal, params.wireframe, params.frontFace);
          case 'mandelbrot-mesh':
            return mesh3dBuilder.buildObjects(fractal, params.wireframe);
          default:
            return [];
        }
      });
    } else {
      printableScene.setContent(params.mode, () => []);
    }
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
  if (renderer) {
    renderer.iter = params.iter;
    renderer.render(baseCtx);
  }
  composeFrame();
}

/** Start over: new canvas size, new renderer, and a full render at `params.iter`. */
function rebuild(): void {
  const show3d = has3DView(params.mode);
  canvas3d.style.display = show3d ? '' : 'none';
  const portrait = window.innerHeight > window.innerWidth;
  // Square 2D canvas: half-screen when paired with 3D view, full-screen otherwise
  const size = show3d
    ? portrait
      ? Math.floor(Math.min(window.innerWidth, window.innerHeight / 2))
      : Math.floor(Math.min(window.innerWidth / 2, window.innerHeight))
    : Math.floor(Math.min(window.innerWidth, window.innerHeight));

  canvas.width = size;
  canvas.height = size;
  baseCanvas.width = size;
  baseCanvas.height = size;

  if (show3d) {
    const width3d = portrait ? window.innerWidth : window.innerWidth - size;
    const height3d = portrait ? window.innerHeight - size : window.innerHeight;
    printableScene.setSize(width3d, height3d);
  }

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
gui.add(params, 'mode', allModes).onChange(() => {
  save('mode', params.mode);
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
const resController = gui.add(params, 'res', 0.5, 4, 0.5).onChange(() => {
  trace = createTrace(canvas.width, canvas.height);
  composeFrame();
});
const tracesController = gui.add(params, 'traces', 1, 50, 1).onChange(() => {
  trace = createTrace(canvas.width, canvas.height);
  composeFrame();
});
const clearTraceController = gui.add(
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
folder3d.add(
  {
    resetCamera: () => {
      printableScene.resetCamera();
      save('camera', printableScene.getCameraState());
    },
  },
  'resetCamera',
);
folder3d
  .add(params, 'ortho')
  .onChange((on: boolean) => {
    printableScene.setOrtho(on);
    save('camera', printableScene.getCameraState());
  });
const wireframeController = folder3d
  .add(params, 'wireframe')
  .onChange((on: boolean) => printableScene.setWireframe(on));
const frontFaceController = folder3d.add(params, 'frontFace').onChange(composeFrame);
const peelController = folder3d
  .add(params, 'peel', 0, 2, 1)
  .onChange((n: number) => printableScene.setPeel(n));
const pluginFolders = new Map<string, GUI>();
for (const plugin of MODEL_PLUGINS) {
  const folder = folder3d.addFolder(plugin.label);
  const p = pluginParams.get(plugin.id)!;
  for (const def of plugin.params) {
    const ctrl =
      def.type === 'number'
        ? folder
            .add(p as Record<string, number>, def.key, def.min, def.max, def.step)
            .onChange(composeFrame)
        : folder.add(p as Record<string, boolean>, def.key).onChange(composeFrame);
    if (def.label) ctrl.name(def.label);
  }
  pluginFolders.set(plugin.id, folder);
}
const exportSTLController = folder3d.add(
  {
    exportSTL: () => {
      const fractal = getFractalLevelParams();
      let stl: STLResult | null = null;
      let filename = '';
      const plugin = getModelPlugin(params.mode);
      if (plugin?.buildSTLGeometry) {
        stl = plugin.buildSTLGeometry(pluginParams.get(plugin.id)!);
        filename = stl ? `${stl.filenamePrefix}.stl` : '';
      } else {
        switch (params.mode) {
          case 'mandelbrot-bands':
            stl = band3dBuilder.buildSTLGeometry(fractal, params.peel);
            break;
          case 'mandelbrot-revolve':
            stl = revolve3dBuilder.buildSTLGeometry(fractal, params.frontFace, params.peel);
            break;
          case 'mandelbrot-mesh':
            stl = mesh3dBuilder.buildSTLGeometry(fractal, params.peel);
            break;
          default:
            break;
        }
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
  const plugin = getModelPlugin(params.mode);
  const isStatic3D = plugin !== undefined;
  const lineMode = isLineMode(params.mode);
  const hasMesh =
    isStatic3D ||
    params.mode === 'mandelbrot-mesh' ||
    params.mode === 'mandelbrot-bands' ||
    params.mode === 'mandelbrot-revolve';

  iterController.show(!isStatic3D);
  resController.show(!isStatic3D);
  clearTraceController.show(!isStatic3D);
  levelController.show(!isStatic3D && !lineMode);
  tracesController.show(lineMode);
  playbackFolder.show(!isStatic3D);

  folder3d.show(has3DView(params.mode));
  wireframeController.show(hasMesh);
  frontFaceController.show(params.mode === 'mandelbrot-revolve');
  exportSTLController.show(
    plugin ? plugin.buildSTLGeometry !== undefined : hasMesh,
  );
  peelController.show(
    params.mode === 'mandelbrot-curves' ||
      params.mode === 'mandelbrot-bands' ||
      params.mode === 'mandelbrot-revolve',
  );
  for (const [id, folder] of pluginFolders) {
    folder.show(id === params.mode);
  }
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
  if (e.button !== 0 || isStatic3DMode(params.mode)) return;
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
