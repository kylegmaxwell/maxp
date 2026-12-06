import Module, { type Manifold, type ManifoldToplevel } from 'manifold-3d';
import manifoldWasmUrl from 'manifold-3d/manifold.wasm?url';
import { BufferAttribute, BufferGeometry, Color } from 'three';

let manifoldPromise: Promise<ManifoldToplevel> | null = null;
let loadedManifold: ManifoldToplevel | null = null;

/** Return the cached `ManifoldToplevel` if already initialized, otherwise `null`. */
export function getLoadedManifold(): ManifoldToplevel | null {
  return loadedManifold;
}

/** Lazily initialize and cache the `manifold-3d` WASM module. */
export function getManifold(): Promise<ManifoldToplevel> {
  if (!manifoldPromise) {
    const isBrowser = typeof document !== 'undefined';
    manifoldPromise = Module(isBrowser ? { locateFile: () => manifoldWasmUrl } : undefined).then(
      (wasm) => {
        wasm.setup();
        loadedManifold = wasm;
        return wasm;
      },
    );
  }
  return manifoldPromise;
}

/**
 * Convert a Z-up `Manifold` solid into an indexed, vertex-colored Three.js `BufferGeometry`
 * compatible with `createPrintMesh()` and `geometryToBinarySTL()`.
 */
export function manifoldToBufferGeometry(manifold: Manifold, colorHex = 0x717680): BufferGeometry {
  const mesh = manifold.getMesh();
  const numProp = mesh.numProp;
  const vertCount = Math.floor(mesh.vertProperties.length / numProp);

  let positions: Float32Array;
  if (numProp === 3) {
    positions = new Float32Array(mesh.vertProperties);
  } else {
    positions = new Float32Array(vertCount * 3);
    for (let i = 0; i < vertCount; i++) {
      const src = i * numProp;
      const dst = i * 3;
      positions[dst] = mesh.vertProperties[src];
      positions[dst + 1] = mesh.vertProperties[src + 1];
      positions[dst + 2] = mesh.vertProperties[src + 2];
    }
  }

  const c = new Color(colorHex);
  const colors = new Float32Array(vertCount * 3);
  for (let i = 0; i < vertCount; i++) {
    const dst = i * 3;
    colors[dst] = c.r;
    colors[dst + 1] = c.g;
    colors[dst + 2] = c.b;
  }

  const geom = new BufferGeometry();
  geom.setAttribute('position', new BufferAttribute(positions, 3));
  geom.setAttribute('color', new BufferAttribute(colors, 3));
  geom.setIndex(new BufferAttribute(new Uint32Array(mesh.triVerts), 1));
  geom.computeVertexNormals();
  return geom;
}
