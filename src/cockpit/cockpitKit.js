// Geometry helpers for the 3D cockpit: a material-bucketing geometry merger,
// extrusion and loft builders. Only used by cockpit.js and cockpitExterior.js.
import * as THREE from 'three';
import { mergeGeometries, toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';

export const D2R = Math.PI / 180;

const KEEP = ['position', 'normal', 'uv'];

/** Compose a Matrix4 from plain arrays (rotation is Euler XYZ radians). */
export function xf(pos = [0, 0, 0], rot = [0, 0, 0], scale = 1) {
  const s = typeof scale === 'number' ? [scale, scale, scale] : scale;
  return new THREE.Matrix4().compose(
    new THREE.Vector3(pos[0], pos[1], pos[2]),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(rot[0], rot[1], rot[2])),
    new THREE.Vector3(s[0], s[1], s[2]),
  );
}

/** Non-indexed copy with only position/normal/uv so any geometries can be merged. */
export function prepGeometry(source) {
  const g = source.index ? source.toNonIndexed() : source.clone();
  for (const name of Object.keys(g.attributes)) {
    if (!KEEP.includes(name)) g.deleteAttribute(name);
  }
  g.clearGroups();
  if (!g.attributes.uv) {
    g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
  }
  if (!g.attributes.normal) g.computeVertexNormals();
  return g;
}

function flipWinding(g) {
  for (const a of Object.values(g.attributes)) {
    const s = a.itemSize;
    const arr = a.array;
    for (let i = 0; i + 2 < a.count; i += 3) {
      for (let k = 0; k < s; k++) {
        const p = (i + 1) * s + k;
        const q = (i + 2) * s + k;
        const t = arr[p];
        arr[p] = arr[q];
        arr[q] = t;
      }
    }
  }
}

/** World-space box projection of UVs so textured surfaces keep a constant texel density. */
function boxUV(g, scale) {
  const p = g.attributes.position;
  const n = g.attributes.normal;
  const uv = g.attributes.uv;
  for (let i = 0; i < p.count; i++) {
    const ax = Math.abs(n.getX(i));
    const ay = Math.abs(n.getY(i));
    const az = Math.abs(n.getZ(i));
    if (ax >= ay && ax >= az) uv.setXY(i, p.getZ(i) * scale, p.getY(i) * scale);
    else if (ay >= az) uv.setXY(i, p.getX(i) * scale, p.getZ(i) * scale);
    else uv.setXY(i, p.getX(i) * scale, p.getY(i) * scale);
  }
}

/** Collects geometry per (material, shadow flags) and merges each bucket into one mesh. */
export class Merger {
  constructor() {
    this.buckets = new Map();
  }

  add(geo, material, matrix = null, opts = {}) {
    const g = prepGeometry(geo);
    if (matrix) {
      g.applyMatrix4(matrix);
      if (matrix.determinant() < 0) flipWinding(g);
    }
    if (opts.uv) boxUV(g, opts.uv);
    const cast = opts.cast ?? false;
    const recv = opts.recv ?? true;
    const key = `${material.uuid}|${cast}|${recv}|${opts.order ?? 0}`;
    let b = this.buckets.get(key);
    if (!b) {
      b = { material, cast, recv, order: opts.order ?? 0, list: [] };
      this.buckets.set(key, b);
    }
    b.list.push(g);
    return this;
  }

  box(material, w, h, d, pos = [0, 0, 0], rot = [0, 0, 0], opts = {}) {
    return this.add(new THREE.BoxGeometry(w, h, d), material, xf(pos, rot), opts);
  }

  /** Cylinder along axis 'x' | 'y' | 'z'; rTop is toward +axis. */
  cyl(material, rTop, rBot, len, pos = [0, 0, 0], axis = 'y', seg = 14, opts = {}) {
    const g = new THREE.CylinderGeometry(rTop, rBot, len, seg, 1);
    if (axis === 'z') g.rotateX(Math.PI / 2);
    else if (axis === 'x') g.rotateZ(-Math.PI / 2);
    return this.add(g, material, xf(pos), opts);
  }

  sphere(material, radii, pos = [0, 0, 0], seg = 14, opts = {}) {
    const r = typeof radii === 'number' ? [radii, radii, radii] : radii;
    return this.add(new THREE.SphereGeometry(1, seg, Math.max(6, seg >> 1)), material, xf(pos, [0, 0, 0], r), opts);
  }

  /** Rectangular beam between two points (w across x-ish, t across y-ish). */
  beam(material, p0, p1, w, t, opts = {}) {
    const a = new THREE.Vector3(...p0);
    const b = new THREE.Vector3(...p1);
    const dir = b.clone().sub(a);
    const len = dir.length();
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir.normalize());
    const m = new THREE.Matrix4().compose(a.add(b).multiplyScalar(0.5), q, new THREE.Vector3(1, 1, 1));
    return this.add(new THREE.BoxGeometry(w, t, len), material, m, opts);
  }

  /** Elliptical tube between two points (rx, rz are the cross-section radii). */
  tube(material, p0, p1, rx, rz, seg = 12, opts = {}) {
    const a = new THREE.Vector3(...p0);
    const b = new THREE.Vector3(...p1);
    const dir = b.clone().sub(a);
    const len = dir.length();
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
    const m = new THREE.Matrix4().compose(a.add(b).multiplyScalar(0.5), q, new THREE.Vector3(rx, len, rz));
    return this.add(new THREE.CylinderGeometry(1, 1, 1, seg, 1), material, m, opts);
  }

  /** Merge every bucket and add one mesh per bucket to `parent`. */
  build(parent) {
    const meshes = [];
    for (const b of this.buckets.values()) {
      const merged = mergeGeometries(b.list, false);
      if (!merged) throw new Error('cockpit: failed to merge geometry buckets');
      const mesh = new THREE.Mesh(merged, b.material);
      mesh.castShadow = b.cast;
      mesh.receiveShadow = b.recv;
      mesh.renderOrder = b.order;
      parent.add(mesh);
      meshes.push(mesh);
      for (const g of b.list) g.dispose();
    }
    this.buckets.clear();
    return meshes;
  }
}

/** Rounded rectangle Shape centred on the origin. */
export function rrect(w, h, r) {
  const s = new THREE.Shape();
  const x = -w / 2;
  const y = -h / 2;
  const rr = Math.min(r, w / 2, h / 2);
  s.moveTo(x + rr, y);
  s.lineTo(x + w - rr, y);
  s.quadraticCurveTo(x + w, y, x + w, y + rr);
  s.lineTo(x + w, y + h - rr);
  s.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  s.lineTo(x + rr, y + h);
  s.quadraticCurveTo(x, y + h, x, y + h - rr);
  s.lineTo(x, y + rr);
  s.quadraticCurveTo(x, y, x + rr, y);
  return s;
}

export function circlePath(r, segs = 32) {
  const p = new THREE.Path();
  p.absarc(0, 0, r, 0, Math.PI * 2, true);
  p.getPoints(segs);
  return p;
}

/** Rounded box via extrusion with a small bevel. Centred on the origin. */
export function roundBox(w, h, d, r = 0.01, bevel = 0.006) {
  const iw = Math.max(0.001, w - 2 * bevel);
  const ih = Math.max(0.001, h - 2 * bevel);
  const g = new THREE.ExtrudeGeometry(rrect(iw, ih, Math.max(0.001, r - bevel)), {
    depth: Math.max(0.001, d - 2 * bevel),
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: 2,
    curveSegments: 4,
  });
  g.translate(0, 0, -(d - 2 * bevel) / 2);
  return g;
}

/**
 * Extrude a (z, y) side-view polygon across x from x0 to x1.
 * `pts` are [z, y] pairs; `holes` an array of such polygons.
 */
export function extrudeZY(pts, x0, x1, { holes = [], smooth = false } = {}) {
  const shape = new THREE.Shape(pts.map(([z, y]) => new THREE.Vector2(-z, y)));
  for (const h of holes) shape.holes.push(new THREE.Path(h.map(([z, y]) => new THREE.Vector2(-z, y))));
  let g = new THREE.ExtrudeGeometry(shape, { depth: x1 - x0, bevelEnabled: false, curveSegments: 6 });
  g.rotateY(Math.PI / 2); // (u, v, w) -> (x = w, y = v, z = -u)
  g.translate(x0, 0, 0);
  if (smooth) g = toCreasedNormals(g, 0.6);
  return g;
}

/** Extrude an (x, z) plan-view polygon vertically from y0 to y1. */
export function extrudeXZ(pts, y0, y1) {
  const shape = new THREE.Shape(pts.map(([x, z]) => new THREE.Vector2(x, -z)));
  const g = new THREE.ExtrudeGeometry(shape, { depth: y1 - y0, bevelEnabled: false, curveSegments: 6 });
  g.rotateX(-Math.PI / 2); // (a, b, w) -> (x = a, y = w, z = -b)
  g.translate(0, y0, 0);
  return g;
}

/**
 * Loft a closed ring of points through several stations. Orientation is detected
 * from the signed volume so callers do not have to care about ring winding.
 */
export function loft(rings, { capStart = true, capEnd = true, crease = 0.7 } = {}) {
  const n = rings[0].length;
  const pos = [];
  const tri = (a, b, c) => {
    pos.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
  };
  const centroid = (ring) => {
    const c = new THREE.Vector3();
    for (const p of ring) c.add(p);
    return c.multiplyScalar(1 / ring.length);
  };
  for (let i = 0; i < rings.length - 1; i++) {
    const r0 = rings[i];
    const r1 = rings[i + 1];
    for (let j = 0; j < n; j++) {
      const k = (j + 1) % n;
      tri(r0[j], r1[k], r1[j]);
      tri(r0[j], r0[k], r1[k]);
    }
  }
  if (capEnd) {
    const r = rings[rings.length - 1];
    const c = centroid(r);
    for (let j = 0; j < n; j++) tri(c, r[j], r[(j + 1) % n]);
  }
  if (capStart) {
    const r = rings[0];
    const c = centroid(r);
    for (let j = 0; j < n; j++) tri(c, r[(j + 1) % n], r[j]);
  }
  let g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  // signed volume: flip when the surface points inward
  let vol = 0;
  for (let i = 0; i < pos.length; i += 9) {
    const ax = pos[i], ay = pos[i + 1], az = pos[i + 2];
    const bx = pos[i + 3], by = pos[i + 4], bz = pos[i + 5];
    const cx = pos[i + 6], cy = pos[i + 7], cz = pos[i + 8];
    vol += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
  }
  if (vol < 0) flipWinding(g);
  g = toCreasedNormals(g, crease);
  return g;
}

/** Rounded-rectangle ring (CCW seen from +z) of 4*(k+1)+4 points. */
export function rrRing(hw, top, bot, r, z = 0, k = 4) {
  const rr = Math.max(0.0005, Math.min(r, hw, (top - bot) / 2));
  const pts = [];
  const corners = [
    [hw - rr, top - rr, 0],
    [-hw + rr, top - rr, 90],
    [-hw + rr, bot + rr, 180],
    [hw - rr, bot + rr, 270],
  ];
  for (const [cx, cy, a0] of corners) {
    for (let i = 0; i <= k; i++) {
      const a = (a0 + (90 * i) / k) * D2R;
      pts.push(new THREE.Vector3(cx + rr * Math.cos(a), cy + rr * Math.sin(a), z));
    }
  }
  // Insert a midpoint on every straight edge (after each corner arc) for well-behaved shading.
  const out = [];
  const per = k + 1;
  for (let c = 0; c < 4; c++) {
    for (let i = 0; i < per; i++) out.push(pts[c * per + i]);
    const a = pts[c * per + per - 1];
    const b = pts[((c + 1) % 4) * per];
    out.push(new THREE.Vector3((a.x + b.x) / 2, (a.y + b.y) / 2, z));
  }
  return out;
}

/** Linear interpolation of a station table [{z, ...}] at z. */
export function sampleStations(stations, z) {
  if (z <= stations[0].z) return { ...stations[0], z };
  const last = stations[stations.length - 1];
  if (z >= last.z) return { ...last, z };
  for (let i = 0; i < stations.length - 1; i++) {
    const a = stations[i];
    const b = stations[i + 1];
    if (z >= a.z && z <= b.z) {
      const t = (z - a.z) / (b.z - a.z);
      const o = { z };
      for (const key of Object.keys(a)) if (key !== 'z') o[key] = a[key] + (b[key] - a[key]) * t;
      return o;
    }
  }
  return { ...last, z };
}

/** Highest y at which a ring crosses the vertical line x = x0 (upper half). */
export function ringTopAtX(ring, x0) {
  let best = -Infinity;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    if ((a.x - x0) * (b.x - x0) <= 0 && a.x !== b.x) {
      const t = (x0 - a.x) / (b.x - a.x);
      best = Math.max(best, a.y + (b.y - a.y) * t);
    }
  }
  return best;
}

/** x of the right-hand (x > 0) crossing of a ring at height y0. */
export function ringSideAtY(ring, y0) {
  let best = -Infinity;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    if ((a.y - y0) * (b.y - y0) <= 0 && a.y !== b.y) {
      const t = (y0 - a.y) / (b.y - a.y);
      best = Math.max(best, a.x + (b.x - a.x) * t);
    }
  }
  return best;
}
