import {
  AmbientLight,
  BufferAttribute,
  BufferGeometry,
  Color,
  CylinderGeometry,
  DirectionalLight,
  DoubleSide,
  ExtrudeGeometry,
  GridHelper,
  Group,
  Line,
  LineBasicMaterial,
  Mesh,
  MeshPhysicalMaterial,
  Object3D,
  PCFSoftShadowMap,
  PerspectiveCamera,
  PMREMGenerator,
  Scene,
  Shape,
  WebGLRenderer,
} from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

/** Real-world metric scale: 1 Three.js unit = 1 mm (50 mm per complex unit => Level 2 is 150 mm long). */
export const MM_PER_UNIT = 50;
/** Shift complex real axis by -0.5 so Level 2 (re in [-2, 1]) is centered on the build plate. */
export const CENTER_RE = -0.5;
/** Bambu A1 mini build plate size in mm. */
export const BUILD_PLATE_SIZE_MM = 180;
/** US Quarter dimensions in mm (24.26 mm diameter x 1.75 mm thickness). */
export const QUARTER_RADIUS_MM = 12.13;
export const QUARTER_THICKNESS_MM = 1.75;
/** Default terrace/band layer step height in mm (10 layers at 0.20 mm print layer height). */
export const DEFAULT_LAYER_HEIGHT = 2.0;
/** Dedicated outer rim wall expansion in mm (5 walls with a 0.4 mm nozzle). */
export const OUTER_RIM_OFFSET_MM = 2.0;

export const DEFAULT_AXIS_HEIGHT = 90;
export const DEFAULT_BASE_HEIGHT = 45;

/** Assemble a `BufferGeometry` with `position` and `color` attributes and computed normals. */
export function buildColoredGeometry(positions: number[], colors: number[]): BufferGeometry {
  const geom = new BufferGeometry();
  geom.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  geom.setAttribute('color', new BufferAttribute(new Float32Array(colors), 3));
  geom.computeVertexNormals();
  return geom;
}

/** Create the standard matte-filament `MeshPhysicalMaterial` for 3D-printed previews. */
export function createPrintMeshMaterial(
  wireframe = false,
  flatShading = true,
): MeshPhysicalMaterial {
  return new MeshPhysicalMaterial({
    color: 0xffffff,
    roughness: 0.78,
    metalness: 0.0,
    clearcoat: 0,
    vertexColors: true,
    wireframe,
    side: DoubleSide,
    flatShading,
  });
}

/** Wrap a vertex-colored `BufferGeometry` in a shadow-casting/receiving `Mesh`. */
export function createPrintMesh(
  geometry: BufferGeometry,
  wireframe = false,
  flatShading = true,
): Mesh {
  const mesh = new Mesh(geometry, createPrintMeshMaterial(wireframe, flatShading));
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

/**
 * Create a Three.js metric reference group (`1 unit = 1 mm`, Z-up) with:
 * - A `180 x 180 mm` Bambu A1 mini build plate (`z in [-1.2, 0]`) with front cutout notch
 *   and front L-shaped calibration test print lines
 * - A `180 x 180 mm` grid with `10 mm` divisions on `z = 0.05`
 * - Colored `+X` (Re), `+Z` (Height), and `-Y` (Im) axis lines
 * - A scale-reference US Quarter (`24.26 mm` diameter x `1.75 mm` thick) at the front-right corner
 */
export function createReferenceAxes(): Group {
  const group = new Group();
  const half = BUILD_PLATE_SIZE_MM / 2; // 90 mm

  // Build plate shape in (x, y) with rear wiper tab and front notch cutout at y = -half
  const plateShape = new Shape();
  const notchHalf = 28;
  const notchDepth = 4;
  plateShape.moveTo(-half, -half);
  plateShape.lineTo(-notchHalf, -half);
  plateShape.lineTo(-notchHalf + 3, -half + notchDepth);
  plateShape.lineTo(notchHalf - 3, -half + notchDepth);
  plateShape.lineTo(notchHalf, -half);
  plateShape.lineTo(half, -half);
  plateShape.lineTo(half, half);
  // Rear tab
  plateShape.lineTo(22, half);
  plateShape.lineTo(18, half + 6);
  plateShape.lineTo(-18, half + 6);
  plateShape.lineTo(-22, half);
  plateShape.lineTo(-half, half);
  plateShape.closePath();

  const plateGeom = new ExtrudeGeometry(plateShape, {
    depth: 1.2,
    bevelEnabled: false,
  });
  // ExtrudeGeometry extrudes in XY along +Z; shift down so top face sits at z = 0 and bottom at z = -1.2
  plateGeom.translate(0, 0, -1.2);

  const plateMat = new MeshPhysicalMaterial({
    color: 0xCCCCCC,
    roughness: 0.85,
    metalness: 0.1,
  });
  const plateMesh = new Mesh(plateGeom, plateMat);
  plateMesh.receiveShadow = true;
  group.add(plateMesh);

  // Front calibration test print / purge lines (along y = -83..-81 mm near the front cutout)
  const makeTestLine = (pts: number[], color: number): Line => {
    const geom = new BufferGeometry();
    geom.setAttribute('position', new BufferAttribute(new Float32Array(pts), 3));
    return new Line(geom, new LineBasicMaterial({ color }));
  };
  group.add(
    makeTestLine(
      [-75, -83, 0.12, -32, -83, 0.12, -32, -81, 0.12, -70, -81, 0.12],
      0x22c55e,
    ),
  );

  // 180 x 180 mm grid with 10 mm squares on XY plane at z = 0.05
  const grid = new GridHelper(BUILD_PLATE_SIZE_MM, 18, 0x4b5563, 0x6b7280);
  grid.rotateX(Math.PI / 2);
  grid.position.z = 0.05;
  group.add(grid);

  const makeAxisLine = (end: [number, number, number], color: number): Line => {
    const geom = new BufferGeometry();
    geom.setAttribute('position', new BufferAttribute(new Float32Array([0, 0, 0.1, ...end]), 3));
    const mat = new LineBasicMaterial({ color });
    return new Line(geom, mat);
  };

  // +X = Re (red), +Z = Height (green), -Y = Im (blue)
  group.add(makeAxisLine([half + 8, 0, 0.1], 0xff5555));
  group.add(makeAxisLine([0, 0, DEFAULT_AXIS_HEIGHT], 0x55dd77));
  group.add(makeAxisLine([0, -(half + 8), 0.1], 0x5599ff));

  // US Quarter scale reference (24.26 mm diameter x 1.75 mm thick) on front-right corner
  const quarterGeom = new CylinderGeometry(
    QUARTER_RADIUS_MM,
    QUARTER_RADIUS_MM,
    QUARTER_THICKNESS_MM,
    48,
  );
  quarterGeom.rotateX(Math.PI / 2);
  const quarterMat = new MeshPhysicalMaterial({
    color: 0xd4d8de,
    roughness: 0.35,
    metalness: 0.85,
  });
  const quarterMesh = new Mesh(quarterGeom, quarterMat);
  quarterMesh.position.set(68, -68, QUARTER_THICKNESS_MM / 2);
  quarterMesh.castShadow = true;
  quarterMesh.receiveShadow = true;
  group.add(quarterMesh);

  return group;
}

/**
 * Stateful Three.js 3D print scene: owns the static base scene (camera, renderer,
 * orbit controls, lighting, and metric `180 x 180 mm` build plate) and caches
 * active fractal objects inside `contentGroup` by content key.
 */
export class PrintableScene {
  readonly scene: Scene;
  readonly camera: PerspectiveCamera;
  readonly renderer: WebGLRenderer;
  readonly controls: OrbitControls;
  readonly contentGroup: Group;
  private readonly referenceAxes: Group;
  private contentKey: string | null = null;
  private peel = 0;

  constructor(readonly canvas: HTMLCanvasElement) {
    this.scene = new Scene();
    this.scene.background = new Color(0x14161c);

    this.camera = new PerspectiveCamera(45, 1, 1, 2000);
    this.camera.up.set(0, 0, 1);
    this.camera.position.set(145, -185, 135);

    this.renderer = new WebGLRenderer({ canvas, antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = PCFSoftShadowMap;

    const pmrem = new PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.target.set(0, 0, 10);
    this.controls.update();
    this.controls.addEventListener('change', () => this.render());

    this.referenceAxes = createReferenceAxes();
    this.scene.add(this.referenceAxes);

    const ambient = new AmbientLight(0xffffff, 0.35);
    const keyLight = new DirectionalLight(0xffffff, 1.3);
    keyLight.position.set(180, -180, 130);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.set(2048, 2048);
    keyLight.shadow.camera.left = -110;
    keyLight.shadow.camera.right = 110;
    keyLight.shadow.camera.top = 110;
    keyLight.shadow.camera.bottom = -110;
    keyLight.shadow.camera.near = 10;
    keyLight.shadow.camera.far = 600;
    keyLight.shadow.bias = -0.0005;
    const fillLight = new DirectionalLight(0x88bbff, 0.3);
    fillLight.position.set(-160, 120, 120);
    this.scene.add(ambient, keyLight, fillLight);

    this.contentGroup = new Group();
    this.scene.add(this.contentGroup);
  }

  /** Resize the 3D viewport and update the camera aspect ratio. */
  setSize(width: number, height: number): void {
    this.renderer.setSize(width, height);
    this.camera.aspect = width / Math.max(1, height);
    this.camera.updateProjectionMatrix();
    this.render();
  }

  /** Remove and dispose all geometries and materials in `contentGroup`. */
  private clearContent(): void {
    while (this.contentGroup.children.length > 0) {
      const obj = this.contentGroup.children.pop()!;
      if (obj instanceof Line || obj instanceof Mesh) {
        obj.geometry.dispose();
        if (Array.isArray(obj.material)) {
          for (const m of obj.material) m.dispose();
        } else {
          obj.material.dispose();
        }
      }
    }
  }

  /**
   * Replace `contentGroup` only when `key` differs from the cached key,
   * preserving the base scene, camera, and build plate across updates.
   */
  setContent(key: string, build: () => Object3D[]): void {
    if (key === this.contentKey) return;
    this.contentKey = key;
    this.clearContent();
    for (const obj of build()) {
      const order = obj.userData.peelOrder;
      if (typeof order === 'number') {
        obj.visible = order >= this.peel;
      }
      this.contentGroup.add(obj);
    }
    this.render();
  }

  /** Highest `peelOrder` among cached objects (0 when empty or single layer) so the innermost layer stays visible. */
  getMaxPeel(): number {
    let maxOrder = 0;
    for (const obj of this.contentGroup.children) {
      const order = obj.userData.peelOrder;
      if (typeof order === 'number' && order > maxOrder) {
        maxOrder = order;
      }
    }
    return maxOrder;
  }

  /** Show/hide cached layers by `userData.peelOrder >= peel` without rebuilding geometry. */
  setPeel(peel: number): void {
    this.peel = peel;
    for (const obj of this.contentGroup.children) {
      const order = obj.userData.peelOrder;
      if (typeof order === 'number') {
        obj.visible = order >= peel;
      }
    }
    this.render();
  }

  /** Toggle wireframe on cached meshes without rebuilding geometry. */
  setWireframe(wireframe: boolean): void {
    for (const obj of this.contentGroup.children) {
      if (obj instanceof Mesh && obj.material instanceof MeshPhysicalMaterial) {
        obj.material.wireframe = wireframe;
      }
    }
    this.render();
  }

  /** Render the Three.js scene onto the canvas. */
  render(): void {
    this.referenceAxes.visible = this.camera.position.z >= 0;
    this.renderer.render(this.scene, this.camera);
  }
}
