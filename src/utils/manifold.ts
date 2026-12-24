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

/** Default crease angle (degrees) above which shared vertices split normals (keeps curved walls smooth and 90° caps flat). */
const CREASE_ANGLE_DEG = 40;

/**
 * Convert a Z-up `Manifold` solid into an indexed, vertex-colored Three.js `BufferGeometry`
 * compatible with `createPrintMesh()` and `geometryToBinarySTL()`, splitting vertex
 * normals across sharp edges (`> CREASE_ANGLE_DEG`) so flat caps don't shade with streaks.
 */
export function manifoldToBufferGeometry(manifold: Manifold, colorHex = 0x717680): BufferGeometry {
  const mesh = manifold.getMesh();
  const numProp = mesh.numProp;
  const rawVertCount = Math.floor(mesh.vertProperties.length / numProp);
  const rawTris = mesh.triVerts;
  const triCount = Math.floor(rawTris.length / 3);

  const rawPos = new Float32Array(rawVertCount * 3);
  if (numProp === 3) {
    rawPos.set(mesh.vertProperties);
  } else {
    for (let i = 0; i < rawVertCount; i++) {
      const src = i * numProp;
      const dst = i * 3;
      rawPos[dst] = mesh.vertProperties[src];
      rawPos[dst + 1] = mesh.vertProperties[src + 1];
      rawPos[dst + 2] = mesh.vertProperties[src + 2];
    }
  }

  // Area-weighted face normals + unit face normals for crease testing
  const faceNormals = new Float32Array(triCount * 3);
  const unitNormals = new Float32Array(triCount * 3);
  const vertIncident: number[][] = Array.from({ length: rawVertCount }, () => []);

  for (let t = 0; t < triCount; t++) {
    const base = t * 3;
    const i0 = rawTris[base];
    const i1 = rawTris[base + 1];
    const i2 = rawTris[base + 2];

    vertIncident[i0].push(base);
    vertIncident[i1].push(base + 1);
    vertIncident[i2].push(base + 2);

    const ax = rawPos[i0 * 3];
    const ay = rawPos[i0 * 3 + 1];
    const az = rawPos[i0 * 3 + 2];
    const ux = rawPos[i1 * 3] - ax;
    const uy = rawPos[i1 * 3 + 1] - ay;
    const uz = rawPos[i1 * 3 + 2] - az;
    const vx = rawPos[i2 * 3] - ax;
    const vy = rawPos[i2 * 3 + 1] - ay;
    const vz = rawPos[i2 * 3 + 2] - az;

    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    faceNormals[base] = nx;
    faceNormals[base + 1] = ny;
    faceNormals[base + 2] = nz;

    const len = Math.hypot(nx, ny, nz);
    if (len > 0) {
      unitNormals[base] = nx / len;
      unitNormals[base + 1] = ny / len;
      unitNormals[base + 2] = nz / len;
    }
  }

  // Group incident triangle corners at each vertex by smooth crease threshold
  const creaseCos = Math.cos((CREASE_ANGLE_DEG * Math.PI) / 180);
  const outPos: number[] = [];
  const outNorm: number[] = [];
  const newIndices = new Uint32Array(rawTris.length);

  for (let v = 0; v < rawVertCount; v++) {
    const corners = vertIncident[v];
    if (corners.length === 0) continue;

    const px = rawPos[v * 3];
    const py = rawPos[v * 3 + 1];
    const pz = rawPos[v * 3 + 2];
    const assigned = new Uint8Array(corners.length);

    for (let i = 0; i < corners.length; i++) {
      if (assigned[i]) continue;
      assigned[i] = 1;
      const outIdx = outPos.length / 3;
      outPos.push(px, py, pz);

      const queue = [i];
      let sumNx = 0;
      let sumNy = 0;
      let sumNz = 0;

      while (queue.length > 0) {
        const curr = queue.pop()!;
        const corner = corners[curr];
        newIndices[corner] = outIdx;
        const triBase = corner - (corner % 3);
        sumNx += faceNormals[triBase];
        sumNy += faceNormals[triBase + 1];
        sumNz += faceNormals[triBase + 2];

        const ux = unitNormals[triBase];
        const uy = unitNormals[triBase + 1];
        const uz = unitNormals[triBase + 2];

        for (let j = 0; j < corners.length; j++) {
          if (assigned[j]) continue;
          const otherBase = corners[j] - (corners[j] % 3);
          const dot =
            ux * unitNormals[otherBase] +
            uy * unitNormals[otherBase + 1] +
            uz * unitNormals[otherBase + 2];
          if (dot >= creaseCos) {
            assigned[j] = 1;
            queue.push(j);
          }
        }
      }

      const nLen = Math.hypot(sumNx, sumNy, sumNz) || 1;
      outNorm.push(sumNx / nLen, sumNy / nLen, sumNz / nLen);
    }
  }

  const outVertCount = outPos.length / 3;
  const c = new Color(colorHex);
  const colors = new Float32Array(outVertCount * 3);
  for (let i = 0; i < outVertCount; i++) {
    const dst = i * 3;
    colors[dst] = c.r;
    colors[dst + 1] = c.g;
    colors[dst + 2] = c.b;
  }

  const geom = new BufferGeometry();
  geom.setAttribute('position', new BufferAttribute(new Float32Array(outPos), 3));
  geom.setAttribute('normal', new BufferAttribute(new Float32Array(outNorm), 3));
  geom.setAttribute('color', new BufferAttribute(colors, 3));
  geom.setIndex(new BufferAttribute(newIndices, 1));
  return geom;
}
