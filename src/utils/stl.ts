import type { BufferGeometry } from 'three';

export interface STLResult {
  geometry: BufferGeometry;
  filenamePrefix: string;
  header?: string;
}

/**
 * Convert a Z-up Three.js `BufferGeometry` (in mm, sitting on `z = 0`) into a binary STL
 * `ArrayBuffer` for Bambu Studio / 3D slicers with outward normals preserved.
 */
export function geometryToBinarySTL(
  geometry: BufferGeometry,
  header = 'Mandelbrot Soap Dish (mm)',
): ArrayBuffer {
  const pos = geometry.getAttribute('position');
  const index = geometry.getIndex();
  const numTris = Math.floor((index ? index.count : pos.count) / 3);
  const buffer = new ArrayBuffer(84 + numTris * 50);
  const view = new DataView(buffer);

  for (let i = 0; i < header.length && i < 80; i++) {
    view.setUint8(i, header.charCodeAt(i));
  }
  view.setUint32(80, numTris, true);

  let offset = 84;
  for (let t = 0; t < numTris; t++) {
    const base = t * 3;
    const i0 = index ? index.getX(base) : base;
    const i1 = index ? index.getX(base + 1) : base + 1;
    const i2 = index ? index.getX(base + 2) : base + 2;

    const ax = pos.getX(i0);
    const ay = pos.getY(i0);
    const az = pos.getZ(i0);

    const bx = pos.getX(i1);
    const by = pos.getY(i1);
    const bz = pos.getZ(i1);

    const cx = pos.getX(i2);
    const cy = pos.getY(i2);
    const cz = pos.getZ(i2);

    const ux = bx - ax;
    const uy = by - ay;
    const uz = bz - az;
    const vx = cx - ax;
    const vy = cy - ay;
    const vz = cz - az;

    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const nLen = Math.hypot(nx, ny, nz);
    if (nLen > 0) {
      nx /= nLen;
      ny /= nLen;
      nz /= nLen;
    }

    view.setFloat32(offset, nx, true);
    view.setFloat32(offset + 4, ny, true);
    view.setFloat32(offset + 8, nz, true);

    view.setFloat32(offset + 12, ax, true);
    view.setFloat32(offset + 16, ay, true);
    view.setFloat32(offset + 20, az, true);

    view.setFloat32(offset + 24, bx, true);
    view.setFloat32(offset + 28, by, true);
    view.setFloat32(offset + 32, bz, true);

    view.setFloat32(offset + 36, cx, true);
    view.setFloat32(offset + 40, cy, true);
    view.setFloat32(offset + 44, cz, true);

    view.setUint16(offset + 48, 0, true);
    offset += 50;
  }

  return buffer;
}

/** Trigger a browser download of `geometry` as a Z-up binary `.stl` file. */
export function downloadGeometrySTL(
  geometry: BufferGeometry,
  filename: string,
  header?: string,
): void {
  const stlBuffer = geometryToBinarySTL(geometry, header);
  const blob = new Blob([stlBuffer], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
