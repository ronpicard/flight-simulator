// LaGuardia airport: runways with FAA markings, taxiways, aprons, terminals, tower,
// lighting aids (edge lights, PAPI, ALSF approach lights, windsock) and parked airliners.
// World frame: +X east, +Y up, -Z north, 1 unit = 1 metre (see docs/architecture.md).
import * as THREE from 'three';
import { project } from './geo.js';
import { WEATHER } from '../sim/weather.js';
import { createAirliner, LIVERY_CODES } from './traffic.js';
import { mergeStaticMeshes, disposeUnused } from './mergeStatic.js';

const FT = 0.3048;
const DEG = Math.PI / 180;

// Layer heights (m). The terrain logarithmic depth buffer needs a visible separation.
const Y_APRON = 0.02;
const Y_TAXI = 0.03;
const Y_RWY = 0.04;
const Y_MARK = 0.05;
const Y_TAXI_MARK = 0.035;
const Y_APRON_MARK = 0.025;

// Edge length (m) of the cells static geometry is merged into, so frustum culling still works.
const MERGE_CELL = 1000;

// ---------------------------------------------------------------------------
// Pure helpers (exported for tests and for the traffic module)
// ---------------------------------------------------------------------------

const toXZ = (p) => (Array.isArray(p) ? { x: p[0], z: p[1] } : p);
const angDiff = (a, b) => Math.abs((((a - b) % 360) + 540) % 360 - 180);

/** Bearing in true degrees (0 = north = -Z, clockwise) from one point to another. */
export function bearingDeg(from, to) {
  const a = toXZ(from);
  const b = toXZ(to);
  const deg = (Math.atan2(b.x - a.x, -(b.z - a.z)) * 180) / Math.PI;
  return (deg + 360) % 360;
}

/**
 * Threshold of the runway end named by a designator such as "31" or "22".
 * It is the end from which the bearing toward the other end is closest to
 * designator * 10 - 13 (true; the magnetic variation is 13 W).
 * Returns { x, z, headingTrueDeg, index, length }.
 */
export function runwayEnd(runway, designator) {
  const a = toXZ(runway.ends[0]);
  const b = toXZ(runway.ends[1]);
  const target = (((parseInt(designator, 10) * 10 - 13) % 360) + 360) % 360;
  const hA = bearingDeg(a, b);
  const hB = bearingDeg(b, a);
  const useA = angDiff(hA, target) <= angDiff(hB, target);
  const p = useA ? a : b;
  return {
    x: p.x,
    z: p.z,
    headingTrueDeg: useA ? hA : hB,
    index: useA ? 0 : 1,
    length: Math.hypot(b.x - a.x, b.z - a.z),
  };
}

/** True when (x, z) lies inside the runway rectangle (optionally grown by `margin`). */
export function pointInRunway(runway, x, z, margin = 0) {
  const a = toXZ(runway.ends[0]);
  const b = toXZ(runway.ends[1]);
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const len = Math.hypot(dx, dz);
  if (len === 0) return false;
  const ux = dx / len;
  const uz = dz / len;
  const rx = x - a.x;
  const rz = z - a.z;
  const along = rx * ux + rz * uz;
  const lateral = -rx * uz + rz * ux;
  return along >= -margin && along <= len + margin && Math.abs(lateral) <= runway.width / 2 + margin;
}

function pointInPoly(ring, x, z) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i];
    const [xj, zj] = ring[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

function polyArea(ring) {
  let a = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x0, z0] = ring[i];
    const [x1, z1] = ring[(i + 1) % ring.length];
    a += x0 * z1 - x1 * z0;
  }
  return a / 2;
}

function distToSegment(px, pz, ax, az, bx, bz) {
  const dx = bx - ax;
  const dz = bz - az;
  const l2 = dx * dx + dz * dz;
  let t = l2 === 0 ? 0 : ((px - ax) * dx + (pz - az) * dz) / l2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), pz - (az + t * dz));
}

/** World offset of a point `s` metres along a runway end's landing direction and `t` to its right. */
function worldAt(end, s, t) {
  const h = end.headingTrueDeg * DEG;
  return {
    x: end.x + s * Math.sin(h) + t * Math.cos(h),
    z: end.z - s * Math.cos(h) + t * Math.sin(h),
  };
}

// ---------------------------------------------------------------------------
// Data
// ---------------------------------------------------------------------------

function fallbackAirport() {
  const e = (lat, lon) => {
    const p = project(lat, lon);
    return [p.x, p.z];
  };
  const tower = project(40.7738, -73.8783);
  return {
    runways: [
      { ref: '4/22', width: 45.7, ends: [e(40.7697, -73.8847), e(40.7853, -73.8694)] },
      { ref: '13/31', width: 45.7, ends: [e(40.7823, -73.8794), e(40.772, -73.8579)] },
    ],
    taxiways: [],
    aprons: [],
    terminals: [],
    tower: { x: tower.x, z: tower.z, height: 71 },
  };
}

function cleanPoint(p) {
  const q = Array.isArray(p) ? [p[0], p[1]] : p && [p.x, p.z];
  return q && Number.isFinite(q[0]) && Number.isFinite(q[1]) ? q : null;
}

function cleanRing(ring) {
  const out = (Array.isArray(ring) ? ring : []).map(cleanPoint).filter(Boolean);
  if (out.length > 1 && out[0][0] === out[out.length - 1][0] && out[0][1] === out[out.length - 1][1]) out.pop();
  return out;
}

/** Validates the JSON (it crosses a trust boundary) and falls back to built-in LGA data. */
function normalizeAirportData(json) {
  const fb = fallbackAirport();
  const runways = (Array.isArray(json?.runways) ? json.runways : [])
    .map((r) => {
      const ends = Array.isArray(r?.ends) ? r.ends.map(cleanPoint) : [];
      const width = Number(r?.width);
      if (ends.length !== 2 || !ends[0] || !ends[1] || !(width > 5)) return null;
      return { ref: String(r.ref ?? ''), width, ends };
    })
    .filter(Boolean);
  if (!runways.length) return fb;
  const taxiways = (Array.isArray(json.taxiways) ? json.taxiways : [])
    .map((t) => ({ ref: String(t?.ref ?? ''), width: Number(t?.width) > 2 ? Number(t.width) : 23, points: cleanRing(t?.points) }))
    .filter((t) => t.points.length >= 2);
  // cleanRing drops a repeated closing vertex, which is wrong for open polylines only if the
  // taxiway truly loops; that case is not used by the data.
  const aprons = (Array.isArray(json.aprons) ? json.aprons : []).map(cleanRing).filter((r) => r.length >= 3);
  const terminals = (Array.isArray(json.terminals) ? json.terminals : [])
    .map((t) => ({ height: Number(t?.height) > 2 ? Number(t.height) : 12, ring: cleanRing(t?.ring) }))
    .filter((t) => t.ring.length >= 3);
  let tower = fb.tower;
  if (json.tower && Number.isFinite(json.tower.x) && Number.isFinite(json.tower.z)) {
    tower = { x: json.tower.x, z: json.tower.z, height: Number(json.tower.height) > 20 ? Number(json.tower.height) : 71 };
  } else if (json.tower && Number.isFinite(json.tower.lat) && Number.isFinite(json.tower.lon)) {
    const p = project(json.tower.lat, json.tower.lon);
    tower = { x: p.x, z: p.z, height: Number(json.tower.height) > 20 ? Number(json.tower.height) : 71 };
  }
  return { runways, taxiways, aprons, terminals, tower };
}

// ---------------------------------------------------------------------------
// Canvas textures (browser only; Node builds use plain colours)
// ---------------------------------------------------------------------------

export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Builds a CanvasTexture, or returns null when there is no DOM (tests, workers). */
export function makeCanvasTexture(w, h, draw, opts = {}) {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  draw(ctx, w, h);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  if (opts.repeat !== false) tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = opts.anisotropy ?? 8;
  return tex;
}

let glowTex;
/** Soft round glow used by light sprites. */
export function glowTexture() {
  if (glowTex === undefined) {
    glowTex = makeCanvasTexture(
      64,
      64,
      (ctx) => {
        const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
        g.addColorStop(0, 'rgba(255,255,255,1)');
        g.addColorStop(0.18, 'rgba(255,255,255,0.85)');
        g.addColorStop(0.5, 'rgba(255,255,255,0.18)');
        g.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, 64, 64);
      },
      { repeat: false, anisotropy: 1 },
    );
  }
  return glowTex;
}

/** Keeps a light sprite readable from far away by growing it with distance. */
export function distanceScaledSprite(sprite, baseSize, perMetre) {
  const wp = new THREE.Vector3();
  sprite.scale.setScalar(baseSize);
  sprite.onBeforeRender = (_renderer, _scene, camera) => {
    sprite.getWorldPosition(wp);
    const d = wp.distanceTo(camera.position);
    sprite.scale.setScalar(Math.max(baseSize, d * perMetre));
    sprite.updateMatrixWorld(true);
  };
  return sprite;
}

function asphaltTexture(S, o) {
  return makeCanvasTexture(S, S, (ctx) => {
    const rnd = rng(o.seed);
    ctx.fillStyle = o.base;
    ctx.fillRect(0, 0, S, S);
    for (let i = 0; i < o.blotches; i++) {
      const x = rnd() * S;
      const y = rnd() * S;
      const r = S * (0.06 + rnd() * 0.22);
      const light = rnd() > 0.5;
      const a = 0.03 + rnd() * 0.06;
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          const g = ctx.createRadialGradient(x + dx * S, y + dy * S, 0, x + dx * S, y + dy * S, r);
          g.addColorStop(0, light ? `rgba(200,200,200,${a})` : `rgba(0,0,0,${a * 1.4})`);
          g.addColorStop(1, 'rgba(0,0,0,0)');
          ctx.fillStyle = g;
          ctx.fillRect(0, 0, S, S);
        }
      }
    }
    const img = ctx.getImageData(0, 0, S, S);
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      const n = (rnd() - 0.5) * o.noise + (rnd() > 0.985 ? 22 : 0);
      d[i] += n;
      d[i + 1] += n;
      d[i + 2] += n;
    }
    ctx.putImageData(img, 0, 0);
    // Grooving: fine transverse lines.
    if (o.grooves) {
      ctx.fillStyle = 'rgba(255,255,255,0.035)';
      for (let y = 0; y < S; y += 3) ctx.fillRect(0, y, S, 1);
    }
    // Slab joints.
    ctx.fillStyle = o.jointColor;
    for (const f of o.joints) {
      ctx.fillRect(Math.round(f * S), 0, Math.max(1, S / 256), S);
      ctx.fillRect(0, Math.round(f * S), S, Math.max(1, S / 256));
    }
    ctx.strokeStyle = 'rgba(0,0,0,0.35)';
    ctx.lineWidth = Math.max(1, S / 400);
    for (let i = 0; i < o.cracks; i++) {
      let x = rnd() * S;
      let y = rnd() * S;
      ctx.beginPath();
      ctx.moveTo(x, y);
      for (let k = 0; k < 6; k++) {
        x += (rnd() - 0.5) * S * 0.12;
        y += (rnd() - 0.3) * S * 0.12;
        ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  });
}

function makeTextures(quality) {
  const S = quality === 'low' ? 256 : 512;
  return {
    runway: asphaltTexture(S, { seed: 11, base: '#3b3c3f', blotches: 22, noise: 26, grooves: true, joints: [0, 0.5], jointColor: 'rgba(0,0,0,0.12)', cracks: 3 }),
    taxiway: asphaltTexture(S, { seed: 23, base: '#454648', blotches: 30, noise: 30, grooves: false, joints: [], jointColor: 'rgba(0,0,0,0)', cracks: 14 }),
    apron: asphaltTexture(S, { seed: 37, base: '#a7a6a1', blotches: 26, noise: 18, grooves: false, joints: [0, 0.5], jointColor: 'rgba(60,60,60,0.45)', cracks: 6 }),
    paint: makeCanvasTexture(256, 256, (ctx, w, h) => {
      const rnd = rng(5);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
      ctx.globalCompositeOperation = 'destination-out';
      for (let i = 0; i < 1500; i++) {
        ctx.fillStyle = `rgba(0,0,0,${0.2 + rnd() * 0.6})`;
        ctx.beginPath();
        ctx.arc(rnd() * w, rnd() * h, 0.35 + rnd() * 1.4, 0, Math.PI * 2);
        ctx.fill();
      }
      for (let i = 0; i < 25; i++) {
        ctx.fillStyle = `rgba(0,0,0,${0.2 + rnd() * 0.4})`;
        ctx.beginPath();
        ctx.ellipse(rnd() * w, rnd() * h, 3 + rnd() * 10, 1 + rnd() * 3, rnd() * 3, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 0.18;
      ctx.fillStyle = '#6b6a60';
      for (let i = 0; i < 200; i++) ctx.fillRect(rnd() * w, rnd() * h, 1 + rnd() * 3, 1 + rnd() * 3);
      ctx.globalAlpha = 1;
    }),
    rubber: makeCanvasTexture(256, 512, (ctx, w, h) => {
      const rnd = rng(77);
      ctx.clearRect(0, 0, w, h);
      const gauss = () => (rnd() + rnd() + rnd() - 1.5) / 1.5;
      for (let i = 0; i < 520; i++) {
        const track = rnd() > 0.5 ? -1 : 1;
        const x = w / 2 + (track * 3.2 + gauss() * 1.6) * (w / 16);
        const y0 = rnd() * h;
        const len = 60 + rnd() * 380;
        ctx.strokeStyle = `rgba(8,8,8,${0.025 + rnd() * 0.06})`;
        ctx.lineWidth = 1 + rnd() * 3;
        ctx.beginPath();
        ctx.moveTo(x, y0);
        ctx.lineTo(x + gauss() * 2, y0 + len);
        ctx.stroke();
      }
      for (let i = 0; i < 40; i++) {
        const track = rnd() > 0.5 ? -1 : 1;
        const x = w / 2 + (track * 3.2 + gauss() * 1.2) * (w / 16);
        const y = rnd() * h;
        const g = ctx.createRadialGradient(x, y, 0, x, y, 14 + rnd() * 22);
        g.addColorStop(0, 'rgba(5,5,5,0.12)');
        g.addColorStop(1, 'rgba(5,5,5,0)');
        ctx.fillStyle = g;
        ctx.fillRect(x - 40, y - 40, 80, 80);
      }
    }),
    facade: makeCanvasTexture(128, 128, (ctx, w, h) => {
      ctx.fillStyle = '#7fa3b4';
      ctx.fillRect(0, 0, w, h);
      const g = ctx.createLinearGradient(0, 0, 0, h * 0.7);
      g.addColorStop(0, '#9fc0cf');
      g.addColorStop(1, '#4d7184');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h * 0.7);
      ctx.fillStyle = '#c9c8c2';
      ctx.fillRect(0, h * 0.7, w, h * 0.3);
      ctx.fillStyle = '#b3b2ac';
      ctx.fillRect(0, h * 0.7, w, 3);
      ctx.fillStyle = '#d6d5cf';
      for (let x = 0; x < w; x += w / 4) ctx.fillRect(x, 0, 3, h * 0.7);
    }),
  };
}

const designatorCache = new Map();
function designatorTexture(str) {
  if (!designatorCache.has(str)) {
    designatorCache.set(
      str,
      makeCanvasTexture(
        512,
        512,
        (ctx, w, h) => {
          const rnd = rng(str.length * 31 + str.charCodeAt(0));
          ctx.clearRect(0, 0, w, h);
          ctx.font = 'bold 100px "Arial Narrow","Helvetica Neue",Arial,sans-serif';
          const m = ctx.measureText(str);
          const sx = (w * 0.94) / m.width;
          const sy = (h * 0.96) / 71.6;
          ctx.save();
          ctx.translate(w / 2, h * 0.98);
          ctx.scale(sx, sy);
          ctx.fillStyle = '#ffffff';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'alphabetic';
          ctx.fillText(str, 0, 0);
          ctx.restore();
          ctx.globalCompositeOperation = 'destination-out';
          for (let i = 0; i < 500; i++) {
            ctx.fillStyle = `rgba(0,0,0,${0.3 + rnd() * 0.7})`;
            ctx.beginPath();
            ctx.arc(rnd() * w, rnd() * h, 0.6 + rnd() * 2.4, 0, Math.PI * 2);
            ctx.fill();
          }
        },
        { repeat: false },
      ),
    );
  }
  return designatorCache.get(str);
}

// ---------------------------------------------------------------------------
// Flat geometry batches
// ---------------------------------------------------------------------------

/** Collects flat polygons (all facing up) into one BufferGeometry. */
class Batch {
  constructor() {
    this.pos = [];
    this.uv = [];
    this.idx = [];
    this.count = 0;
  }

  /** World-plane polygon of [x, z] points, optionally with explicit triangles. UVs are world metres / tile. */
  world(points, y, tile = 4, tris = null) {
    const base = this.count;
    for (const [x, z] of points) {
      this.pos.push(x, y, z);
      this.uv.push(x / tile, -z / tile);
    }
    this.count += points.length;
    const list = tris ?? Array.from({ length: points.length - 2 }, (_, i) => [0, i + 1, i + 2]);
    for (const [ia, ib, ic] of list) {
      const a = points[ia];
      const b = points[ib];
      const c = points[ic];
      const ny = (b[1] - a[1]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[1] - a[1]);
      if (ny >= 0) this.idx.push(base + ia, base + ib, base + ic);
      else this.idx.push(base + ia, base + ic, base + ib);
    }
  }

  /** Polygon in a runway-end frame: points are [s, t] (s along landing direction, t to the right). */
  poly(points, y, tile = 4) {
    this.world(
      points.map(([s, t]) => [t, -s]),
      y,
      tile,
    );
  }

  quad(s0, s1, t0, t1, y, tile = 4) {
    this.poly(
      [
        [s0, t0],
        [s0, t1],
        [s1, t1],
        [s1, t0],
      ],
      y,
      tile,
    );
  }

  /** Quad with explicit 0..1 UVs (u across t, v along s). */
  texQuad(s0, s1, t0, t1, y, uRepeat = 1, vRepeat = 1, u0 = 0, v0 = 0) {
    const base = this.count;
    const corners = [
      [s0, t0, 0, 0],
      [s0, t1, 1, 0],
      [s1, t1, 1, 1],
      [s1, t0, 0, 1],
    ];
    for (const [s, t, u, v] of corners) {
      this.pos.push(t, y, -s);
      this.uv.push(u0 + u * uRepeat, v0 + v * vRepeat);
    }
    this.count += 4;
    this.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

  get empty() {
    return this.count === 0;
  }

  mesh(material, renderOrder = 0) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    const normals = new Float32Array(this.count * 3);
    for (let i = 0; i < this.count; i++) normals[i * 3 + 1] = 1;
    g.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setIndex(this.idx);
    g.computeBoundingSphere();
    const m = new THREE.Mesh(g, material);
    m.renderOrder = renderOrder;
    return m;
  }
}

function addInstances(parent, geometry, material, matrices) {
  if (!matrices.length) return null;
  const mesh = new THREE.InstancedMesh(geometry, material, matrices.length);
  matrices.forEach((m, i) => mesh.setMatrixAt(i, m));
  mesh.instanceMatrix.needsUpdate = true;
  parent.add(mesh);
  return mesh;
}

const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
function mat4(x, y, z, sx = 1, sy = 1, sz = 1, ry = 0) {
  _e.set(0, ry, 0);
  return new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), _q.setFromEuler(_e), new THREE.Vector3(sx, sy, sz));
}

/** Ribbon along a polyline with mitred offsets; `offset` shifts the centreline sideways. */
function addRibbon(batch, pts, offset, halfW, y, tile = 4) {
  const n = pts.length;
  const norms = [];
  for (let i = 0; i < n; i++) {
    const dirs = [];
    if (i > 0) dirs.push([pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]]);
    if (i < n - 1) dirs.push([pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]]);
    let nx = 0;
    let nz = 0;
    const perps = dirs.map(([dx, dz]) => {
      const l = Math.hypot(dx, dz) || 1;
      return [dz / l, -dx / l];
    });
    for (const [px, pz] of perps) {
      nx += px;
      nz += pz;
    }
    const l = Math.hypot(nx, nz) || 1;
    nx /= l;
    nz /= l;
    const dot = Math.max(0.5, nx * perps[0][0] + nz * perps[0][1]);
    norms.push([nx / dot, nz / dot]);
  }
  for (let i = 0; i < n - 1; i++) {
    const [ax, az] = pts[i];
    const [bx, bz] = pts[i + 1];
    const [an, am] = norms[i];
    const [bn, bm] = norms[i + 1];
    batch.world(
      [
        [ax + an * (offset + halfW), az + am * (offset + halfW)],
        [ax + an * (offset - halfW), az + am * (offset - halfW)],
        [bx + bn * (offset - halfW), bz + bm * (offset - halfW)],
        [bx + bn * (offset + halfW), bz + bm * (offset + halfW)],
      ],
      y,
      tile,
    );
  }
}

// ---------------------------------------------------------------------------
// Runways
// ---------------------------------------------------------------------------

function designatorsOf(rw) {
  return rw.ref.split('/').map((s) => s.trim()).filter((s) => /^\d+/.test(s));
}

function buildRunway(rw, mats, tex, opts) {
  const { length: L, width: W } = rw;
  const R = new THREE.Group();
  R.name = `runway-${rw.ref}`;
  R.position.set(rw.ends[0][0], 0, rw.ends[0][1]);
  R.rotation.y = -rw.headingTrueDeg * DEG;
  const E1 = new THREE.Group();
  E1.position.set(0, 0, -L);
  E1.rotation.y = Math.PI;
  R.add(E1);
  const frames = [R, E1];

  // Pavement.
  const surf = new THREE.PlaneGeometry(W, L);
  surf.rotateX(-Math.PI / 2);
  surf.translate(0, Y_RWY, -L / 2);
  const uv = surf.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, (uv.getX(i) * W) / 15.24, (uv.getY(i) * L) / 15.24);
  const pave = new THREE.Mesh(surf, mats.runway);
  pave.renderOrder = 1;
  R.add(pave);

  // Per-end markings, each in its own landing frame.
  const designators = designatorsOf(rw);
  const designatorAt = [null, null];
  for (const d of designators) designatorAt[runwayEnd(rw, d).index] ??= d;
  if (!designatorAt[0] && !designatorAt[1] && designators.length === 2) [designatorAt[0], designatorAt[1]] = designators;

  frames.forEach((frame, e) => {
    const white = new Batch();
    const yellow = new Batch();
    const rubber = new Batch();
    const y = Y_MARK;
    const nStr = W >= 40 ? 6 : 4;
    const strW = 5.75 * FT;
    const strL = 150 * FT;
    const thr = 6;
    for (const side of [-1, 1]) {
      for (let k = 0; k < nStr; k++) {
        const outer = W / 2 - strW - k * 2 * strW;
        const inner = outer - strW;
        white.quad(thr, thr + strL, Math.min(side * outer, side * inner), Math.max(side * outer, side * inner), y);
      }
    }
    // Touchdown zone bars (the 1000 ft position is taken by the aiming point blocks).
    const tdz = [
      [500, 3],
      [1500, 2],
      [2000, 2],
      [2500, 1],
      [3000, 1],
    ];
    if (L > 1500) {
      for (const [ft, count] of tdz) {
        const s0 = ft * FT;
        if (s0 + 25 > L / 2) continue;
        for (const side of [-1, 1]) {
          for (let k = 0; k < count; k++) {
            const t0 = 5.5 + k * (1.83 + 1.52);
            white.quad(s0, s0 + 75 * FT, Math.min(side * t0, side * (t0 + 1.83)), Math.max(side * t0, side * (t0 + 1.83)), y);
          }
        }
      }
      const aim0 = 1020 * FT;
      for (const side of [-1, 1]) {
        const t0 = 36 * FT;
        const t1 = t0 + 30 * FT;
        white.quad(aim0, aim0 + 150 * FT, Math.min(side * t0, side * t1), Math.max(side * t0, side * t1), y);
      }
    }
    // Blast pad with chevrons beyond the end, only when there is room.
    const padOk = !opts.isWater || [-5, -30, -58].every((s) => [-W / 2, 0, W / 2].every((t) => {
      const p = worldAt({ x: rw.ends[e][0], z: rw.ends[e][1], headingTrueDeg: (rw.headingTrueDeg + e * 180) % 360 }, s, t);
      return !opts.isWater(p.x, p.z);
    }));
    if (padOk) {
      const pad = new Batch();
      pad.texQuad(-60, 0, -W / 2, W / 2, Y_RWY, W / 15.24, 60 / 15.24);
      const padMesh = pad.mesh(mats.runway, 1);
      frame.add(padMesh);
      for (const apex of [-8, -38]) {
        for (const side of [-1, 1]) {
          yellow.poly(
            [
              [apex, 0],
              [apex - 16, side * 16],
              [apex - 17.4, side * 16],
              [apex - 1.4, 0],
            ],
            y,
          );
        }
      }
    }
    // Runway designator.
    const desig = designatorAt[e];
    const dTex = desig && designatorTexture(desig);
    if (dTex) {
      const wq = desig.length >= 2 ? 19.5 : 9.5;
      const num = new Batch();
      const s0 = thr + strL + 12;
      num.texQuad(s0, s0 + 60 * FT, -wq / 2, wq / 2, y);
      const mat = mats.paintWhite.clone();
      mat.map = dTex;
      mat.needsUpdate = true;
      frame.add(num.mesh(mat, 3));
    }
    // Tyre marks in the touchdown zone.
    if (tex.rubber && L > 1500) {
      rubber.texQuad(240, 900, -8, 8, Y_RWY + 0.004, 1, 660 / 64, 0, 0);
      frame.add(rubber.mesh(mats.rubber, 2));
    }
    if (!white.empty) frame.add(white.mesh(mats.paintWhite, 3));
    if (!yellow.empty) frame.add(yellow.mesh(mats.paintYellow, 3));
  });

  // Centreline and side stripes (end-0 frame).
  const white = new Batch();
  const pitch = 200 * FT;
  const dash = 120 * FT;
  const usable = L - 180;
  const n = Math.max(1, Math.floor((usable + 80 * FT) / pitch));
  const total = n * pitch - 80 * FT;
  const start = (L - total) / 2;
  for (let i = 0; i < n; i++) white.quad(start + i * pitch, start + i * pitch + dash, -0.45, 0.45, Y_MARK);
  for (const side of [-1, 1]) {
    white.quad(0, L, Math.min(side * (W / 2 - 1.2), side * (W / 2 - 0.3)), Math.max(side * (W / 2 - 1.2), side * (W / 2 - 0.3)), Y_MARK);
  }
  R.add(white.mesh(mats.paintWhite, 3));

  // Edge and threshold lights.
  const edge = [];
  const green = [];
  const red = [];
  for (let s = 0; s <= L + 0.1; s += 60) {
    edge.push(mat4(W / 2 + 1.5, 0, -s), mat4(-(W / 2 + 1.5), 0, -s));
  }
  for (let t = -W / 2 + 1; t <= W / 2 - 0.9; t += 3) {
    green.push(mat4(t, 0, 0.6), mat4(t, 0, -L - 0.6));
    red.push(mat4(t, 0, -0.6), mat4(t, 0, -L + 0.6));
  }
  addInstances(R, mats.lightGeo, mats.edgeLight, edge);
  addInstances(R, mats.lightGeo, mats.greenLight, green);
  addInstances(R, mats.lightGeo, mats.redLight, red);

  return { group: R, frames };
}

// ---------------------------------------------------------------------------
// PAPI, approach lights, windsock
// ---------------------------------------------------------------------------

function buildPapi(frame, end, W) {
  const thresholds = [3.5, 3.17, 2.83, 2.5]; // the box nearest the runway has the highest angle
  const g = new THREE.Group();
  g.name = 'papi';
  const housingGeo = new THREE.BoxGeometry(1.5, 1.0, 1.3);
  const housingMat = new THREE.MeshStandardMaterial({ color: 0x555a60, roughness: 0.6 });
  const legGeo = new THREE.BoxGeometry(0.25, 0.45, 0.25);
  const lensGeo = new THREE.PlaneGeometry(1.15, 0.62);
  const boxes = [];
  const s = 1000 * FT;
  thresholds.forEach((threshold, i) => {
    const t = -(W / 2 + 14 + i * 9);
    const housing = new THREE.Mesh(housingGeo, housingMat);
    housing.position.set(t, 0.95, -s);
    housing.rotation.x = 3 * DEG;
    const leg = new THREE.Mesh(legGeo, housingMat);
    leg.position.set(t, 0.22, -s);
    const lensMat = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false });
    const lens = new THREE.Mesh(lensGeo, lensMat);
    lens.position.set(t, 0.98, -s + 0.66);
    lens.userData.noMerge = true; // its colour changes every frame
    g.add(housing, leg, lens);
    const w = worldAt(end, s, t);
    boxes.push({ threshold, mat: lensMat, pos: new THREE.Vector3(w.x, 0.98, w.z) });
  });
  frame.add(g);
  const h = end.headingTrueDeg * DEG;
  const dir = { x: Math.sin(h), z: -Math.cos(h) };
  const white = new THREE.Color(0xffffff);
  const red = new THREE.Color(0xff2a10);
  const off = new THREE.Color(0x2a2a2a);
  const v = new THREE.Vector3();
  return (cam) => {
    for (const b of boxes) {
      v.copy(cam).sub(b.pos);
      const behind = -(v.x * dir.x + v.z * dir.z);
      const horiz = Math.hypot(v.x, v.z);
      const lateral = Math.abs(v.x * dir.z - v.z * dir.x);
      if (behind <= 0 || Math.atan2(lateral, behind) > 32 * DEG || horiz > 18000) {
        b.mat.color.copy(off);
        continue;
      }
      const elev = Math.atan2(v.y, horiz) / DEG;
      b.mat.color.copy(elev > b.threshold ? white : red);
    }
  };
}

function buildApproachLights(frame, mats, quality) {
  const g = new THREE.Group();
  g.name = 'alsf';
  const STATIONS = 30;
  const step = 30;
  const white = [];
  const redL = [];
  const poles = [];
  const beams = [];
  const piles = [];
  const lampY = 1.15;
  for (let k = 1; k <= STATIONS; k++) {
    const z = k * step;
    for (let i = -2; i <= 2; i++) white.push(mat4(i * 0.75, lampY, z));
    poles.push(mat4(0, 0.3, z));
    if (quality !== 'low') piles.push(mat4(-0.8, -3.4, z), mat4(0.8, -3.4, z));
    if (k <= 9) {
      for (const side of [-1, 1]) for (let i = 0; i < 3; i++) redL.push(mat4(side * (7.6 + i * 0.75), lampY, z));
    }
  }
  for (const [k, half] of [[5, 9], [10, 15]]) {
    const z = k * step;
    for (let t = -half; t <= half + 0.01; t += 1.5) if (Math.abs(t) > 1.6) white.push(mat4(t, lampY, z));
    beams.push(mat4(0, lampY - 0.12, z, half * 2, 1, 1));
  }
  // Pier deck under the lights.
  const deck = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.5, STATIONS * step), mats.dark);
  deck.position.set(0, -0.15, STATIONS * step * 0.5 + 15);
  g.add(deck);
  addInstances(g, mats.alsfLamp, mats.lampWhite, white);
  addInstances(g, mats.alsfLamp, mats.lampRed, redL);
  addInstances(g, new THREE.CylinderGeometry(0.05, 0.05, 1.2, 6), mats.pier, poles);
  addInstances(g, new THREE.BoxGeometry(1, 0.1, 0.12), mats.pier, beams);
  addInstances(g, new THREE.CylinderGeometry(0.4, 0.4, 7, 8), mats.pier, piles);

  // Sequenced flasher "rabbit": a bright sprite stepping toward the runway twice per second.
  const spriteMat = (opacity) =>
    new THREE.SpriteMaterial({
      map: glowTexture(),
      color: 0xffffff,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      transparent: true,
      opacity,
      fog: false,
      toneMapped: false,
    });
  const rabbit = distanceScaledSprite(new THREE.Sprite(spriteMat(1)), 6, 0.004);
  const trail = distanceScaledSprite(new THREE.Sprite(spriteMat(0.5)), 4, 0.003);
  rabbit.visible = false;
  trail.visible = false;
  g.add(rabbit, trail);
  frame.add(g);
  return (t) => {
    const phase = (t * 2) % 1;
    if (phase > 0.8) {
      rabbit.visible = false;
      trail.visible = false;
      return;
    }
    const idx = STATIONS - Math.floor((phase / 0.8) * STATIONS);
    rabbit.visible = true;
    rabbit.position.set(0, lampY + 0.4, idx * step);
    trail.visible = idx < STATIONS;
    trail.position.set(0, lampY + 0.3, Math.min(STATIONS, idx + 1) * step);
  };
}

function buildWindsock(pos) {
  const g = new THREE.Group();
  g.name = 'windsock';
  g.userData.noMerge = true; // animated every frame
  g.position.set(pos.x, 0, pos.z);
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.12, 6.5, 8), new THREE.MeshStandardMaterial({ color: 0xd8d8d8, roughness: 0.5 }));
  pole.position.y = 3.25;
  const base = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.5, 0.3, 10), new THREE.MeshStandardMaterial({ color: 0x888888 }));
  base.position.y = 0.15;
  g.add(pole, base);
  const pivot = new THREE.Group();
  pivot.position.y = 6.45;
  g.add(pivot);
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.55, 0.04, 6, 16), new THREE.MeshStandardMaterial({ color: 0x777777 }));
  pivot.add(ring);
  const orange = new THREE.MeshStandardMaterial({ color: 0xff6a1a, roughness: 0.8, side: THREE.DoubleSide });
  const white = new THREE.MeshStandardMaterial({ color: 0xf4f4f4, roughness: 0.8, side: THREE.DoubleSide });
  const segs = [];
  let parent = pivot;
  const SEG_LEN = 0.62;
  const radii = [0.55, 0.48, 0.41, 0.34, 0.27, 0.2];
  for (let i = 0; i < 5; i++) {
    const seg = new THREE.Group();
    const geo = new THREE.CylinderGeometry(radii[i + 1], radii[i], SEG_LEN, 14, 1, true);
    geo.rotateX(-Math.PI / 2); // axis along -Z, wide end toward the pole
    const m = new THREE.Mesh(geo, i % 2 ? white : orange);
    m.position.z = -SEG_LEN / 2;
    seg.add(m);
    seg.position.z = i === 0 ? 0 : -SEG_LEN;
    parent.add(seg);
    segs.push(seg);
    parent = seg;
  }
  const downwind = (WEATHER.windFromTrueDeg + 180) * DEG;
  const extend = Math.min(1, WEATHER.windSpeedKt / 15);
  g.userData.update = (t) => {
    pivot.rotation.y = -downwind + Math.sin(t * 0.55) * 0.14 + Math.sin(t * 1.4) * 0.05;
    segs.forEach((s, i) => {
      s.rotation.x = -(1 - extend) * 0.34 + Math.sin(t * 1.9 + i * 0.8) * 0.05 * (i + 1) * 0.5;
      s.rotation.y = Math.sin(t * 1.3 + i * 0.6) * 0.04 * (i + 1);
    });
  };
  g.userData.update(0);
  return g;
}

// ---------------------------------------------------------------------------
// Taxiways, aprons, terminals, tower, piers
// ---------------------------------------------------------------------------

function buildTaxiways(taxiways, mats) {
  const group = new THREE.Group();
  group.name = 'taxiways';
  const surf = new Batch();
  const lines = new Batch();
  for (const tw of taxiways) {
    const hw = tw.width / 2;
    const pts = tw.points;
    for (let i = 0; i < pts.length - 1; i++) {
      const [ax, az] = pts[i];
      const [bx, bz] = pts[i + 1];
      const l = Math.hypot(bx - ax, bz - az) || 1;
      const nx = ((bz - az) / l) * hw;
      const nz = (-(bx - ax) / l) * hw;
      surf.world(
        [
          [ax + nx, az + nz],
          [ax - nx, az - nz],
          [bx - nx, bz - nz],
          [bx + nx, bz + nz],
        ],
        Y_TAXI,
        20,
      );
    }
    for (const [x, z] of pts) {
      const disc = [];
      for (let k = 0; k < 20; k++) disc.push([x + Math.cos((k / 20) * Math.PI * 2) * hw, z + Math.sin((k / 20) * Math.PI * 2) * hw]);
      surf.world(disc, Y_TAXI, 20);
    }
    addRibbon(lines, pts, 0, 0.15, Y_TAXI_MARK);
    addRibbon(lines, pts, hw - 0.7, 0.12, Y_TAXI_MARK);
    addRibbon(lines, pts, -(hw - 0.7), 0.12, Y_TAXI_MARK);
  }
  if (!surf.empty) group.add(surf.mesh(mats.taxiway, 0));
  if (!lines.empty) group.add(lines.mesh(mats.paintYellow, 1));
  return group;
}

function buildAprons(aprons, mats) {
  const group = new THREE.Group();
  group.name = 'aprons';
  const surf = new Batch();
  for (const ring of aprons) {
    const contour = ring.map(([x, z]) => new THREE.Vector2(x, z));
    const tris = THREE.ShapeUtils.triangulateShape(contour, []);
    if (tris.length) surf.world(ring, Y_APRON, 15.24, tris);
  }
  if (!surf.empty) group.add(surf.mesh(mats.apron, 0));
  return group;
}

function buildTerminals(terminals, mats, tex) {
  const group = new THREE.Group();
  group.name = 'terminals';
  const wallMat = tex.facade ? mats.wallTextured : mats.wallPlain;
  for (const t of terminals) {
    const shape = new THREE.Shape(t.ring.map(([x, z]) => new THREE.Vector2(x, -z)));
    const geo = new THREE.ExtrudeGeometry(shape, { depth: t.height, bevelEnabled: false, curveSegments: 1 });
    geo.rotateX(-Math.PI / 2);
    const mesh = new THREE.Mesh(geo, [mats.roof, wallMat]);
    group.add(mesh);
  }
  return group;
}

function buildTower(tower, mats) {
  const g = new THREE.Group();
  g.name = 'tower';
  g.position.set(tower.x, 0, tower.z);
  const cabH = 6;
  const shaftH = tower.height - cabH - 7;
  const shaft = new THREE.Mesh(new THREE.CylinderGeometry(2.6, 4.6, shaftH, 20), mats.concrete);
  shaft.position.y = shaftH / 2;
  g.add(shaft);
  const base = new THREE.Mesh(new THREE.BoxGeometry(14, 5, 14), mats.concrete);
  base.position.y = 2.5;
  g.add(base);
  const skirt = new THREE.Mesh(new THREE.CylinderGeometry(7.4, 2.7, 3, 20), mats.concrete);
  skirt.position.y = shaftH + 1.5;
  g.add(skirt);
  const cab = new THREE.Group();
  cab.position.y = shaftH + 3;
  const glass = new THREE.Mesh(new THREE.CylinderGeometry(8.4, 7.4, cabH, 24, 1, true), mats.towerGlass);
  glass.position.y = cabH / 2;
  cab.add(glass);
  const console_ = new THREE.Mesh(new THREE.CylinderGeometry(5.6, 5.6, 2.6, 16), mats.dark);
  console_.position.y = 1.3;
  cab.add(console_);
  const mull = [];
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    mull.push(mat4(Math.cos(a) * 7.9, cabH / 2, Math.sin(a) * 7.9, 1, 1, 1, 0));
  }
  addInstances(cab, new THREE.BoxGeometry(0.18, cabH, 0.18), mats.concrete, mull);
  const roof = new THREE.Mesh(new THREE.CylinderGeometry(9.2, 8.6, 0.8, 24), mats.roof);
  roof.position.y = cabH + 0.4;
  cab.add(roof);
  const dome = new THREE.Mesh(new THREE.CylinderGeometry(2.4, 5.2, 1.4, 16), mats.concrete);
  dome.position.y = cabH + 1.5;
  cab.add(dome);
  const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.14, 11, 6), mats.dark);
  mast.position.y = cabH + 7;
  cab.add(mast);
  const dish = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 1.1, 0.5, 14), mats.concrete);
  dish.position.set(0, cabH + 3, 0);
  cab.add(dish);
  const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.28, 8, 6), new THREE.MeshBasicMaterial({ color: 0xff3020, toneMapped: false }));
  beacon.position.y = cabH + 12.6;
  cab.add(beacon);
  g.add(cab);
  return g;
}

/** Deck fascia and pile rows wherever pavement stands over water. */
function buildPiers(runways, aprons, isWater, mats) {
  const group = new THREE.Group();
  group.name = 'piers';
  if (!isWater) return group;
  const piles = [];
  const fascia = [];
  const MAX = 5000;
  const addPile = (x, z) => {
    if (piles.length < MAX && isWater(x, z)) piles.push(mat4(x, -2.9, z));
  };
  const addFascia = (ring) => {
    const sgn = polyArea(ring) >= 0 ? 1 : -1;
    for (let i = 0; i < ring.length; i++) {
      const [ax, az] = ring[i];
      const [bx, bz] = ring[(i + 1) % ring.length];
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 0.5) continue;
      const nx = (sgn * (bz - az)) / len;
      const nz = (-sgn * (bx - ax)) / len;
      const segs = Math.max(1, Math.ceil(len / 12));
      for (let k = 0; k < segs; k++) {
        const t = (k + 0.5) / segs;
        const cx = ax + (bx - ax) * t + nx * 0.2;
        const cz = az + (bz - az) * t + nz * 0.2;
        if (fascia.length < MAX && isWater(cx, cz)) {
          const m = new THREE.Matrix4().compose(
            new THREE.Vector3(cx, -1.46, cz),
            new THREE.Quaternion().setFromEuler(new THREE.Euler(0, Math.atan2(-(bz - az), bx - ax), 0)),
            new THREE.Vector3(len / segs + 0.05, 3, 0.4),
          );
          fascia.push(m);
        }
      }
    }
  };
  for (const rw of runways) {
    const h = rw.headingTrueDeg * DEG;
    const dir = { x: Math.sin(h), z: -Math.cos(h) };
    const right = { x: Math.cos(h), z: Math.sin(h) };
    const [ox, oz] = rw.ends[0];
    const at = (s, t) => [ox + dir.x * s + right.x * t, oz + dir.z * s + right.z * t];
    addFascia([at(0, -rw.width / 2), at(0, rw.width / 2), at(rw.length, rw.width / 2), at(rw.length, -rw.width / 2)]);
    for (let s = 0; s <= rw.length; s += 14) {
      for (const f of [-1, -0.5, 0, 0.5, 1]) {
        const [x, z] = at(s, f * (rw.width / 2 - 1));
        addPile(x, z);
      }
    }
  }
  for (const ring of aprons) {
    addFascia(ring);
    const xs = ring.map((p) => p[0]);
    const zs = ring.map((p) => p[1]);
    for (let x = Math.min(...xs); x <= Math.max(...xs); x += 16) {
      for (let z = Math.min(...zs); z <= Math.max(...zs); z += 16) if (pointInPoly(ring, x, z)) addPile(x, z);
    }
  }
  const pileGeo = new THREE.CylinderGeometry(0.45, 0.5, 6, 8);
  const fasciaGeo = new THREE.BoxGeometry(1, 1, 1);
  const p = addInstances(group, pileGeo, mats.pier, piles);
  const f = addInstances(group, fasciaGeo, mats.pierDeck, fascia);
  if (p) p.frustumCulled = false;
  if (f) f.frustumCulled = false;
  return group;
}

// ---------------------------------------------------------------------------
// Gates, jet bridges
// ---------------------------------------------------------------------------

function planGates(terminals, inApron, onRunway, maxGates) {
  const lists = terminals.map((t) => {
    const ring = t.ring;
    const area = polyArea(ring);
    const sgn = area >= 0 ? 1 : -1;
    const gates = [];
    for (let i = 0; i < ring.length; i++) {
      const [ax, az] = ring[i];
      const [bx, bz] = ring[(i + 1) % ring.length];
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 45) continue;
      const e = { x: (bx - ax) / len, z: (bz - az) / len };
      const n = { x: sgn * e.z, z: -sgn * e.x };
      const count = Math.floor((len - 6) / 42);
      for (let k = 0; k < count; k++) {
        const along = (len - (count - 1) * 42) / 2 + k * 42;
        const p = { x: ax + e.x * along, z: az + e.z * along };
        const c = { x: p.x + n.x * 31, z: p.z + n.z * 31 };
        const nose = { x: p.x + n.x * 14, z: p.z + n.z * 14 };
        if (pointInPoly(ring, p.x + n.x * 3, p.z + n.z * 3)) continue;
        if (!inApron(c.x, c.z) || !inApron(nose.x, nose.z) || onRunway(c.x, c.z)) continue;
        gates.push({ edge: p, n, centre: c, heading: bearingDeg({ x: 0, z: 0 }, { x: -n.x, z: -n.z }), large: Math.abs(area) > 6000 });
      }
    }
    return gates;
  });
  const chosen = [];
  for (let round = 0; chosen.length < maxGates; round++) {
    let any = false;
    for (const gates of lists) {
      if (gates[round] && chosen.length < maxGates) {
        chosen.push(gates[round]);
        any = true;
      }
    }
    if (!any) break;
  }
  return chosen;
}

function buildJetBridge(gate, mats) {
  const g = new THREE.Group();
  const h = gate.heading * DEG;
  const door = new THREE.Vector3(-1.95, 0, -13.2).applyAxisAngle(new THREE.Vector3(0, 1, 0), -h);
  const dx = gate.centre.x + door.x;
  const dz = gate.centre.z + door.z;
  const dist = (dx - gate.edge.x) * gate.n.x + (dz - gate.edge.z) * gate.n.z;
  if (dist < 4 || dist > 40) return g;
  const yaw = Math.atan2(gate.n.x, gate.n.z);
  const tubeLen = dist - 1.4;
  const tube = new THREE.Mesh(new THREE.BoxGeometry(2.6, 2.7, tubeLen), mats.bridge);
  const mid = { x: dx - gate.n.x * (1.4 + tubeLen / 2), z: dz - gate.n.z * (1.4 + tubeLen / 2) };
  tube.position.set(mid.x, 4.0, mid.z);
  tube.rotation.y = yaw;
  const band = new THREE.Mesh(new THREE.BoxGeometry(2.66, 0.8, tubeLen * 0.88), mats.dark);
  band.position.set(mid.x, 4.2, mid.z);
  band.rotation.y = yaw;
  const cab = new THREE.Mesh(new THREE.BoxGeometry(3.2, 2.9, 3), mats.bridge);
  cab.position.set(dx - gate.n.x * 0.1, 3.7, dz - gate.n.z * 0.1);
  cab.rotation.y = yaw;
  const rot = new THREE.Mesh(new THREE.CylinderGeometry(2.3, 2.3, 4.6, 14), mats.bridge);
  rot.position.set(gate.edge.x + gate.n.x * 1.2, 3.0, gate.edge.z + gate.n.z * 1.2);
  const col = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.25, 3, 8), mats.dark);
  col.position.set(dx - gate.n.x * (dist * 0.55), 1.5, dz - gate.n.z * (dist * 0.55));
  g.add(tube, band, cab, rot, col);
  return g;
}

// ---------------------------------------------------------------------------
// Pavement query index
// ---------------------------------------------------------------------------

function buildPavedIndex(runways, taxiways, aprons) {
  const elems = [];
  for (const rw of runways) {
    const xs = rw.ends.map((e) => e[0]);
    const zs = rw.ends.map((e) => e[1]);
    const m = rw.width;
    elems.push({ k: 0, rw, minX: Math.min(...xs) - m, maxX: Math.max(...xs) + m, minZ: Math.min(...zs) - m, maxZ: Math.max(...zs) + m });
  }
  for (const tw of taxiways) {
    const hw = tw.width / 2;
    for (let i = 0; i < tw.points.length - 1; i++) {
      const [ax, az] = tw.points[i];
      const [bx, bz] = tw.points[i + 1];
      elems.push({ k: 1, ax, az, bx, bz, hw, minX: Math.min(ax, bx) - hw, maxX: Math.max(ax, bx) + hw, minZ: Math.min(az, bz) - hw, maxZ: Math.max(az, bz) + hw });
    }
  }
  for (const ring of aprons) {
    const xs = ring.map((p) => p[0]);
    const zs = ring.map((p) => p[1]);
    elems.push({ k: 2, ring, minX: Math.min(...xs), maxX: Math.max(...xs), minZ: Math.min(...zs), maxZ: Math.max(...zs) });
  }
  const minX = Math.min(...elems.map((e) => e.minX));
  const maxX = Math.max(...elems.map((e) => e.maxX));
  const minZ = Math.min(...elems.map((e) => e.minZ));
  const maxZ = Math.max(...elems.map((e) => e.maxZ));
  const CELL = 50;
  const nx = Math.ceil((maxX - minX) / CELL) + 1;
  const nz = Math.ceil((maxZ - minZ) / CELL) + 1;
  const cells = new Array(nx * nz).fill(null);
  for (const e of elems) {
    const x0 = Math.max(0, Math.floor((e.minX - minX) / CELL));
    const x1 = Math.min(nx - 1, Math.floor((e.maxX - minX) / CELL));
    const z0 = Math.max(0, Math.floor((e.minZ - minZ) / CELL));
    const z1 = Math.min(nz - 1, Math.floor((e.maxZ - minZ) / CELL));
    for (let cx = x0; cx <= x1; cx++) {
      for (let cz = z0; cz <= z1; cz++) (cells[cz * nx + cx] ??= []).push(e);
    }
  }
  const candidates = (x, z) => {
    if (x < minX || x > maxX || z < minZ || z > maxZ) return null;
    return cells[Math.floor((z - minZ) / CELL) * nx + Math.floor((x - minX) / CELL)];
  };
  const hit = (e, x, z) => {
    if (e.k === 0) return pointInRunway(e.rw, x, z);
    if (e.k === 1) return distToSegment(x, z, e.ax, e.az, e.bx, e.bz) <= e.hw;
    return pointInPoly(e.ring, x, z);
  };
  return {
    isPaved(x, z) {
      const c = candidates(x, z);
      if (!c) return false;
      for (const e of c) if (hit(e, x, z)) return true;
      return false;
    },
    runwayAt(x, z) {
      const c = candidates(x, z);
      if (!c) return null;
      for (const e of c) if (e.k === 0 && pointInRunway(e.rw, x, z)) return e.rw.ref;
      return null;
    },
    inApron(x, z) {
      const c = candidates(x, z);
      if (!c) return false;
      for (const e of c) if (e.k === 2 && pointInPoly(e.ring, x, z)) return true;
      return false;
    },
  };
}

// ---------------------------------------------------------------------------
// Materials
// ---------------------------------------------------------------------------

function makeMaterials(tex) {
  const polygon = { polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 };
  const paint = (color) =>
    new THREE.MeshStandardMaterial({
      color,
      map: tex.paint,
      alphaTest: tex.paint ? 0.4 : 0,
      roughness: 0.85,
      metalness: 0,
      ...polygon,
    });
  const lightGeo = new THREE.CylinderGeometry(0.1, 0.12, 0.3, 8);
  lightGeo.translate(0, 0.15, 0);
  const alsfLamp = new THREE.CylinderGeometry(0.2, 0.2, 0.16, 8);
  const basic = (color) => new THREE.MeshBasicMaterial({ color, toneMapped: false });
  const std = (color, rough = 0.85, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness: rough, ...extra });
  const facade = tex.facade;
  if (facade) facade.repeat.set(1 / 8, 1 / 4);
  return {
    runway: new THREE.MeshStandardMaterial({ color: tex.runway ? 0xffffff : 0x3b3c3f, map: tex.runway, roughness: 0.92, metalness: 0, ...polygon, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }),
    taxiway: new THREE.MeshStandardMaterial({ color: tex.taxiway ? 0xffffff : 0x454648, map: tex.taxiway, roughness: 0.93, metalness: 0 }),
    apron: new THREE.MeshStandardMaterial({ color: tex.apron ? 0xffffff : 0xa7a6a1, map: tex.apron, roughness: 0.9, metalness: 0 }),
    paintWhite: paint(0xeeeee8),
    paintYellow: paint(0xe8b810),
    rubber: new THREE.MeshStandardMaterial({
      color: tex.rubber ? 0xffffff : 0x111111,
      map: tex.rubber,
      transparent: true,
      opacity: tex.rubber ? 1 : 0,
      depthWrite: false,
      roughness: 1,
      ...polygon,
    }),
    lightGeo,
    alsfLamp,
    edgeLight: basic(0xfff6e0),
    greenLight: basic(0x30ff60),
    redLight: basic(0xff2a20),
    lampWhite: basic(0xffffff),
    lampRed: basic(0xff3020),
    pier: std(0x6b6e70, 0.9),
    pierDeck: std(0x8a8c8c, 0.9),
    roof: std(0xe5e3dc, 0.8),
    concrete: std(0xd6d4cc, 0.85),
    dark: std(0x2a2d30, 0.7),
    bridge: std(0xc7cacd, 0.6, { metalness: 0.2 }),
    wallPlain: std(0x8aa5b3, 0.35, { metalness: 0.2 }),
    wallTextured: new THREE.MeshStandardMaterial({ map: facade, roughness: 0.4, metalness: 0.15 }),
    towerGlass: new THREE.MeshStandardMaterial({ color: 0x2f6a58, transparent: true, opacity: 0.6, roughness: 0.08, metalness: 0.4, side: THREE.DoubleSide }),
  };
}

// ---------------------------------------------------------------------------
// Airport
// ---------------------------------------------------------------------------

/**
 * @param {object} airportJson  contents of public/data/lga-airport.json (or null for the built-in fallback)
 * @param {{ quality?: 'low'|'medium'|'high', terrain?: { isWater(x: number, z: number): boolean },
 *   obstacles?: { addRing(xs, zs, y0, y1): void, addCylinder(cx, cz, radius, y0, y1): void } }} [options]
 *   `obstacles` optionally receives the terminal footprints and the control tower as solid obstacles.
 */
export function createAirport(airportJson, options = {}) {
  const quality = options.quality ?? 'high';
  const terrain = options.terrain ?? null;
  const obstacles = options.obstacles ?? null;
  const isWater = terrain && typeof terrain.isWater === 'function' ? (x, z) => terrain.isWater(x, z) : null;
  const data = normalizeAirportData(airportJson);
  const tex = makeTextures(quality);
  if (tex.facade) tex.facade.wrapS = tex.facade.wrapT = THREE.RepeatWrapping;
  const mats = makeMaterials(tex);

  const root = new THREE.Group();
  root.name = 'airport';
  const updaters = [];
  const papiUpdaters = [];

  const runways = data.runways.map((r) => {
    const a = r.ends[0];
    const b = r.ends[1];
    return {
      ref: r.ref,
      ends: r.ends,
      width: r.width,
      headingTrueDeg: bearingDeg({ x: a[0], z: a[1] }, { x: b[0], z: b[1] }),
      length: Math.hypot(b[0] - a[0], b[1] - a[1]),
    };
  });

  const index = buildPavedIndex(runways, data.taxiways, data.aprons);

  // Ground surfaces.
  root.add(buildAprons(data.aprons, mats));
  root.add(buildTaxiways(data.taxiways, mats));

  // Runways, markings and lights.
  let windsockEnd = null;
  runways.forEach((rw) => {
    const built = buildRunway(rw, mats, tex, { isWater });
    root.add(built.group);
    for (const d of designatorsOf(rw)) {
      const end = runwayEnd(rw, d);
      papiUpdaters.push(buildPapi(built.frames[end.index], end, rw.width));
      if (d.replace(/\D/g, '') === '22') updaters.push(buildApproachLights(built.frames[end.index], mats, quality));
      if (d.replace(/\D/g, '') === '31') windsockEnd = { end, width: rw.width };
    }
  });
  if (windsockEnd) {
    const p = worldAt(windsockEnd.end, 150, windsockEnd.width / 2 + 22);
    const sock = buildWindsock(p);
    root.add(sock);
    updaters.push(sock.userData.update);
  }

  // Terminals, tower, piers.
  if (data.terminals.length) root.add(buildTerminals(data.terminals, mats, tex));
  root.add(buildTower(data.tower, mats));
  if (obstacles) {
    for (const t of data.terminals) {
      obstacles.addRing(
        t.ring.map((p) => p[0]),
        t.ring.map((p) => p[1]),
        0,
        t.height,
      );
    }
    obstacles.addCylinder(data.tower.x, data.tower.z, 8.5, 0, data.tower.height);
  }
  root.add(buildPiers(runways, data.aprons, isWater, mats));

  // Gate lead-in lines, parked airliners and jet bridges.
  const parked = [];
  const gates = planGates(data.terminals, index.inApron, (x, z) => index.runwayAt(x, z) !== null, quality === 'low' ? 6 : 12);
  if (gates.length) {
    const leadIn = new Batch();
    gates.forEach((gate, i) => {
      const a = [gate.edge.x + gate.n.x * 12, gate.edge.z + gate.n.z * 12];
      const b = [gate.edge.x + gate.n.x * 58, gate.edge.z + gate.n.z * 58];
      addRibbon(leadIn, [a, b], 0, 0.15, Y_APRON_MARK);
      const plane = createAirliner({ livery: LIVERY_CODES[i % LIVERY_CODES.length] });
      plane.userData.setGear(true);
      plane.userData.setLights(false);
      plane.position.set(gate.centre.x, plane.userData.groundOffset + Y_APRON, gate.centre.z);
      plane.rotation.y = -gate.heading * DEG;
      root.add(plane);
      parked.push(plane);
      if (gate.large) root.add(buildJetBridge(gate, mats));
    });
    root.add(leadIn.mesh(mats.paintYellow, 1));
  }

  const startEnd = (() => {
    const rw31 = runways.find((r) => designatorsOf(r).some((d) => parseInt(d, 10) === 31));
    if (rw31) return runwayEnd(rw31, '31');
    const rw = runways[0];
    return { x: rw.ends[0][0], z: rw.ends[0][1], headingTrueDeg: rw.headingTrueDeg };
  })();
  const sp = worldAt(startEnd, 40, 0);
  const startPosition = { x: sp.x, z: sp.z, headingTrueDeg: startEnd.headingTrueDeg };

  // Everything built so far is static except the PAPI lenses, the approach "rabbit" sprites, the
  // windsock and the airliners' light sprites (all flagged or not meshes), so bake it into a few
  // meshes per material and ~1 km cell. Transparent meshes and instanced lights stay as they are.
  mergeStaticMeshes(root, { cellSize: MERGE_CELL, name: 'airport-static', bakeColours: true });
  disposeUnused(root, Object.values(mats));

  const camPos = new THREE.Vector3();
  function update(camera, timeSec = 0) {
    if (camera) {
      camera.getWorldPosition(camPos);
      for (const f of papiUpdaters) f(camPos);
    }
    for (const u of updaters) u(timeSec);
    for (const p of parked) p.userData.animate(timeSec);
  }

  return {
    object: root,
    startPosition,
    runways,
    gates,
    tower: data.tower,
    isPaved: index.isPaved,
    runwayAt: index.runwayAt,
    update,
  };
}
