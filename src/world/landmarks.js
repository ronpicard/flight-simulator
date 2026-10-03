// Landmarks: New York bridges, the Statue of Liberty, Unisphere, Citi Field and a few stacks and water towers.
//
//   createLandmarks(terrain, { quality }) -> { object, report }
//
// Positions come from project(lat, lon). Bridge endpoints are treated as the two shores: the builder samples the
// land/water mask along the axis, puts the towers (or arch and piers) at the shoreline of the water crossing and
// runs the approach spans back to land. `report` lists, per bridge, what was adjusted against the mask.
//
// Each landmark is a Group holding a few merged meshes (vertex-coloured solids, an alpha-tested truss panel mesh
// and a line set for suspenders and stays), so the whole set stays at a few dozen draw calls.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { project } from './geo.js';

const UNIT_BOX = new THREE.BoxGeometry(1, 1, 1);
const Z_AXIS = new THREE.Vector3(0, 0, 1);
const Y_AXIS = new THREE.Vector3(0, 1, 0);
const _q = new THREE.Quaternion();
const _m = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _d = new THREE.Vector3();

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const lerp = (a, b, t) => a + (b - a) * t;

/** Accumulates vertex-coloured, non-indexed geometry for merging into one mesh. */
class Parts {
  constructor() {
    this.geoms = [];
  }

  add(geom, hex, matrix) {
    const g = geom.index ? geom.toNonIndexed() : geom.clone();
    if (matrix) g.applyMatrix4(matrix);
    for (const name of ['uv', 'uv1', 'uv2']) if (g.hasAttribute(name)) g.deleteAttribute(name);
    if (!g.hasAttribute('normal')) g.computeVertexNormals();
    const col = new THREE.Color(hex);
    const n = g.attributes.position.count;
    const arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      arr[i * 3] = col.r;
      arr[i * 3 + 1] = col.g;
      arr[i * 3 + 2] = col.b;
    }
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    this.geoms.push(g);
  }

  box(cx, cy, cz, w, h, d, hex, rotY = 0) {
    _q.setFromAxisAngle(Y_AXIS, rotY);
    _m.compose(_p.set(cx, cy, cz), _q, _s.set(w, h, d));
    this.add(UNIT_BOX, hex, _m);
  }

  /** Box spanning y0..y1 (rather than centred). */
  column(cx, cz, w, d, y0, y1, hex, rotY = 0) {
    this.box(cx, (y0 + y1) / 2, cz, w, y1 - y0, d, hex, rotY);
  }

  bar(ax, ay, az, bx, by, bz, th, hex) {
    const dx = bx - ax,
      dy = by - ay,
      dz = bz - az;
    const len = Math.hypot(dx, dy, dz);
    if (len < 1e-3) return;
    _q.setFromUnitVectors(Z_AXIS, _d.set(dx / len, dy / len, dz / len));
    _m.compose(_p.set((ax + bx) / 2, (ay + by) / 2, (az + bz) / 2), _q, _s.set(th, th, len));
    this.add(UNIT_BOX, hex, _m);
  }

  /** Round bar between two points. */
  rod(ax, ay, az, bx, by, bz, radius, hex, sides = 6) {
    const dx = bx - ax,
      dy = by - ay,
      dz = bz - az;
    const len = Math.hypot(dx, dy, dz);
    if (len < 1e-3) return;
    _q.setFromUnitVectors(Y_AXIS, _d.set(dx / len, dy / len, dz / len));
    _m.compose(_p.set((ax + bx) / 2, (ay + by) / 2, (az + bz) / 2), _q, _s.set(1, 1, 1));
    this.add(new THREE.CylinderGeometry(radius, radius, len, sides, 1), hex, _m);
  }

  /** Tapered box from y0 (w0 x d0) to y1 (w1 x d1) centred on (cx, cz). */
  frustum(cx, cz, w0, d0, w1, d1, y0, y1, hex) {
    const g = new THREE.BoxGeometry(1, 1, 1);
    const pos = g.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const top = pos.getY(i) > 0;
      pos.setXYZ(i, cx + pos.getX(i) * (top ? w1 : w0), top ? y1 : y0, cz + pos.getZ(i) * (top ? d1 : d0));
    }
    g.computeVertexNormals();
    this.add(g, hex);
  }

  mesh(material) {
    if (!this.geoms.length) return null;
    const merged = mergeGeometries(this.geoms, false);
    merged.computeBoundingSphere();
    return new THREE.Mesh(merged, material);
  }
}

// ---------------------------------------------------------------------------------------------
// Bridge helpers
// ---------------------------------------------------------------------------------------------

function makeTrussTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  g.strokeStyle = '#fff';
  g.fillStyle = '#fff';
  g.lineWidth = 9;
  g.fillRect(0, 0, 128, 12);
  g.fillRect(0, 116, 128, 12);
  g.fillRect(0, 0, 8, 128);
  g.beginPath();
  g.moveTo(0, 0);
  g.lineTo(128, 128);
  g.moveTo(128, 0);
  g.lineTo(0, 128);
  g.stroke();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = THREE.RepeatWrapping;
  t.anisotropy = 4;
  return t;
}

function makeFrame(a, b) {
  const dx = b.x - a.x,
    dz = b.z - a.z;
  const L = Math.hypot(dx, dz);
  return { A: a, B: b, dirX: dx / L, dirZ: dz / L, L, rotY: Math.atan2(-dz, dx) };
}

/** local (s along axis, t lateral) to world x/z */
function toWorld(f, s, t) {
  return { x: f.A.x + f.dirX * s - f.dirZ * t, z: f.A.z + f.dirZ * s + f.dirX * t };
}

function isWaterAt(terrain, f, s, t = 0) {
  const w = toWorld(f, s, t);
  return terrain.isWater(w.x, w.z);
}

function isLandAt(terrain, f, s, t = 0) {
  const w = toWorld(f, s, t);
  return terrain.isLand(w.x, w.z) && !terrain.isWater(w.x, w.z);
}

/** Contiguous water crossings along the axis (s ranges), longer than 40 m. */
function findWaterRuns(terrain, f, margin) {
  const step = 6;
  const runs = [];
  let start = null;
  for (let s = -margin; s <= f.L + margin; s += step) {
    const w = isWaterAt(terrain, f, s);
    if (w && start === null) start = s;
    if (!w && start !== null) {
      runs.push([start, s - step]);
      start = null;
    }
  }
  if (start !== null) runs.push([start, f.L + margin]);
  return runs.filter((r) => r[1] - r[0] >= 40);
}

function profileY(profile, s) {
  if (s <= profile[0][0]) return profile[0][1];
  for (let i = 1; i < profile.length; i++) {
    if (s <= profile[i][0]) {
      const t = (s - profile[i - 1][0]) / (profile[i][0] - profile[i - 1][0] || 1);
      return lerp(profile[i - 1][1], profile[i][1], t);
    }
  }
  return profile[profile.length - 1][1];
}

/** Deck slab along a piecewise-linear profile, plus truss side panels and land piers. */
function addDeck(ctx, profile, spec) {
  const { P, truss, terrain, f } = ctx;
  const W = spec.deckW;
  const th = spec.deckThick ?? 2.2;
  const Hp = spec.trussH ?? 8;
  for (let i = 1; i < profile.length; i++) {
    const [s0, y0] = profile[i - 1];
    const [s1, y1] = profile[i];
    const len = Math.hypot(s1 - s0, y1 - y0);
    if (len < 0.5) continue;
    const ang = Math.atan2(y1 - y0, s1 - s0);
    _q.setFromAxisAngle(Z_AXIS, ang);
    _m.compose(_p.set((s0 + s1) / 2, (y0 + y1) / 2 - th / 2, 0), _q, _s.set(1, 1, 1));
    P.add(new THREE.BoxGeometry(len, th, W), spec.deckHex ?? 0x3d3e42, _m);
    // truss panels (double-sided, alpha tested), both sides
    for (const side of [-1, 1]) {
      const z = (side * W) / 2;
      const yb0 = y0 - Hp * 0.45,
        yt0 = y0 + Hp * 0.55,
        yb1 = y1 - Hp * 0.45,
        yt1 = y1 + Hp * 0.55;
      const u0 = s0 / Hp,
        u1 = s1 / Hp;
      const base = truss.pos.length / 3;
      truss.pos.push(s0, yb0, z, s1, yb1, z, s1, yt1, z, s0, yt0, z);
      truss.uv.push(u0, 0, u1, 0, u1, 1, u0, 1);
      for (let k = 0; k < 4; k++) truss.nor.push(0, 0, side);
      truss.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
  }
  // approach piers where the deck stands well above dry land
  const s0 = profile[0][0],
    s1 = profile[profile.length - 1][0];
  const pierGap = spec.pierGap ?? 40;
  for (let s = s0 + pierGap / 2; s < s1; s += pierGap) {
    const y = profileY(profile, s);
    if (y < 6) continue;
    if (spec.noPierZones?.some(([a, b]) => s > a && s < b)) continue;
    if (!isLandAt(terrain, f, s, 0)) continue;
    P.column(s, 0, 3, W * 0.5, 0, y - th, spec.pierHex ?? 0x8c8a85);
  }
}

function newCtx(terrain, f, materials, solidParts) {
  return {
    P: solidParts,
    terrain,
    f,
    materials,
    truss: { pos: [], uv: [], nor: [], idx: [] },
    lines: [],
  };
}

function finishBridge(ctx, spec, name) {
  const g = new THREE.Group();
  g.name = name;
  g.position.set(ctx.f.A.x, 0, ctx.f.A.z);
  g.rotation.y = ctx.f.rotY;
  const solid = ctx.P.mesh(ctx.materials.solid);
  if (solid) g.add(solid);
  const tr = ctx.truss;
  if (tr.pos.length) {
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(tr.pos, 3));
    geom.setAttribute('normal', new THREE.Float32BufferAttribute(tr.nor, 3));
    geom.setAttribute('uv', new THREE.Float32BufferAttribute(tr.uv, 2));
    geom.setIndex(tr.idx);
    geom.computeBoundingSphere();
    const mat = ctx.materials.truss.clone();
    mat.color.set(spec.steelHex ?? 0x777b80);
    g.add(new THREE.Mesh(geom, mat));
  }
  if (ctx.lines.length) {
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(ctx.lines, 3));
    geom.computeBoundingSphere();
    g.add(new THREE.LineSegments(geom, new THREE.LineBasicMaterial({ color: spec.lineHex ?? 0x2d3035 })));
  }
  return g;
}

// ---------------------------------------------------------------------------------------------
// Towers
// ---------------------------------------------------------------------------------------------

function pointedArchPoints(cx, y0, ySpring, w) {
  // lancet arch: vertical sides to ySpring, then two arcs meeting at the apex
  const pts = [[cx - w / 2, y0], [cx - w / 2, ySpring]];
  const segs = 6;
  for (let i = 1; i <= segs; i++) {
    const a = Math.PI - (i / segs) * (Math.PI / 3); // centre at right edge, radius w
    pts.push([cx + w / 2 + w * Math.cos(a), ySpring + w * Math.sin(a)]);
  }
  for (let i = 1; i < segs; i++) {
    const a = Math.PI / 3 - (i / segs) * (Math.PI / 3); // centre at left edge
    pts.push([cx - w / 2 + w * Math.cos(a), ySpring + w * Math.sin(a)]);
  }
  pts.push([cx + w / 2, ySpring], [cx + w / 2, y0]);
  return pts;
}

function gothicTower(ctx, sx, spec) {
  const Wt = spec.deckW + 14;
  const Ht = spec.towerH;
  const depth = 14;
  const hb = Wt / 2 + 3,
    ht = (Wt / 2) * 0.84;
  const shape = new THREE.Shape();
  shape.moveTo(-hb, -8);
  shape.lineTo(hb, -8);
  shape.lineTo(ht, Ht);
  shape.lineTo(-ht, Ht);
  shape.closePath();
  const archW = Wt * 0.2;
  const ySpring = spec.deckH + 26;
  for (const side of [-1, 1]) {
    const pts = pointedArchPoints(side * Wt * 0.24, spec.deckH - 0.5, ySpring, archW);
    const hole = new THREE.Path();
    hole.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) hole.lineTo(pts[i][0], pts[i][1]);
    hole.closePath();
    shape.holes.push(hole);
    // small upper window arch
    const up = pointedArchPoints(side * Wt * 0.24, ySpring + 12, ySpring + 14, archW * 0.45);
    const h2 = new THREE.Path();
    h2.moveTo(up[0][0], up[0][1]);
    for (let i = 1; i < up.length; i++) h2.lineTo(up[i][0], up[i][1]);
    h2.closePath();
    if (ySpring + 14 + archW * 0.45 * 0.9 < Ht - 3) shape.holes.push(h2);
  }
  const geo = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false, curveSegments: 4 });
  geo.translate(0, 0, -depth / 2);
  geo.rotateY(-Math.PI / 2);
  geo.translate(sx, 0, 0);
  ctx.P.add(geo, spec.stoneHex ?? 0xb0a28a);
  // cornice and cap
  ctx.P.column(sx, 0, depth + 2, Wt * 0.84 + 3, Ht, Ht + 2.5, 0x9c8f78);
  for (const side of [-1, 1]) ctx.P.column(sx, side * ht * 0.62, 5, 5, Ht + 2.5, Ht + 8, 0x9c8f78);
}

function steelTower(ctx, sx, spec, cz) {
  const { P } = ctx;
  const t = spec.tower;
  const Ht = spec.towerH;
  const base = -6;
  const legW = t.legW,
    legD = t.legD;
  const wTop = legW * (t.taper ?? 0.7),
    dTop = legD * (t.taper ?? 0.7);
  const wBot = legW * 1.2,
    dBot = legD * 1.2;
  const steel = spec.steelHex ?? 0x777b80;
  const widthAt = (y) => lerp(wBot, wTop, (y - base) / (Ht - base));
  const depthAt = (y) => lerp(dBot, dTop, (y - base) / (Ht - base));
  for (const side of [-1, 1]) {
    const lz = side * cz;
    P.column(sx, lz, legW + 7, legD + 8, base, 2.5, spec.pierHex ?? 0x8c8a85);
    if (t.lattice && !ctx.low) {
      const panels = Math.max(4, Math.round((Ht - 4) / 18));
      const ys = [];
      for (let i = 0; i <= panels; i++) ys.push(lerp(2.5, Ht, i / panels));
      const corner = (y, cx, cy) => [sx + cx * depthAt(y) * 0.5, lz + cy * widthAt(y) * 0.5];
      for (const [cx, cy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        const a = corner(ys[0], cx, cy),
          b = corner(Ht, cx, cy);
        P.bar(a[0], ys[0], a[1], b[0], Ht, b[1], 1.3, steel);
      }
      const faces = [[[-1, -1], [1, -1]], [[1, -1], [1, 1]], [[1, 1], [-1, 1]], [[-1, 1], [-1, -1]]];
      for (let i = 0; i < panels; i++) {
        for (const [c0, c1] of faces) {
          const a0 = corner(ys[i], c0[0], c0[1]),
            a1 = corner(ys[i + 1], c1[0], c1[1]);
          const b0 = corner(ys[i], c1[0], c1[1]),
            b1 = corner(ys[i + 1], c0[0], c0[1]);
          P.bar(a0[0], ys[i], a0[1], a1[0], ys[i + 1], a1[1], 0.6, steel);
          P.bar(b0[0], ys[i], b0[1], b1[0], ys[i + 1], b1[1], 0.6, steel);
        }
        const y = ys[i + 1];
        const c0 = corner(y, -1, -1),
          c1 = corner(y, 1, 1);
        P.bar(c0[0], y, c0[1], c1[0], y, c1[1], 0.5, steel);
      }
    } else {
      P.frustum(sx, lz, dBot, wBot, dTop, wTop, base + 8, Ht, steel);
    }
  }
  // cross struts between the legs, with optional X bracing between consecutive struts
  const innerZ = cz - widthAt(Ht * 0.5) / 2;
  const struts = [0, ...t.struts.map((f) => spec.deckH + 5 + f * (Ht - spec.deckH - 8)), Ht - 3.5];
  const strutH = t.strutH ?? 3.5;
  struts.forEach((y, i) => {
    if (i === 0) return;
    P.column(sx, 0, depthAt(y) * 0.8, innerZ * 2 + 2, y - strutH / 2, y + strutH / 2, steel);
    if (t.xBrace) {
      const yPrev = i === 1 ? spec.deckH + 4 : struts[i - 1] + strutH / 2;
      const yTop = y - strutH / 2;
      if (yTop - yPrev > 6) {
        P.bar(sx, yPrev, -innerZ, sx, yTop, innerZ, 1.2, steel);
        P.bar(sx, yPrev, innerZ, sx, yTop, -innerZ, 1.2, steel);
      }
    }
  });
  // saddle blocks
  for (const side of [-1, 1]) P.column(sx, side * cz, legD * 1.1, legW * 1.1, Ht, Ht + 1.5, 0x4a4d52);
}

// ---------------------------------------------------------------------------------------------
// Suspension bridge
// ---------------------------------------------------------------------------------------------

const SUSPENSION_BRIDGES = [
  {
    name: 'Brooklyn Bridge',
    mainSpan: 486,
    a: [40.7042, -73.9925],
    b: [40.7101, -74.0007],
    towerH: 84,
    deckH: 41,
    deckW: 26,
    trussH: 5,
    style: 'gothic',
    stays: true,
    sideSusp: true,
    hang: 14,
    steelHex: 0x6d655a,
    deckHex: 0x4a4540,
    stoneHex: 0xb3a58b,
  },
  {
    name: 'Manhattan Bridge',
    mainSpan: 448,
    a: [40.7046, -73.9897],
    b: [40.7135, -73.9932],
    towerH: 100,
    deckH: 41,
    deckW: 34,
    trussH: 12,
    style: 'steel',
    sideSusp: false,
    hang: 16,
    steelHex: 0x4e78a8,
    deckHex: 0x44464a,
    tower: { legW: 5, legD: 6, taper: 0.75, struts: [0.25, 0.55, 0.8], xBrace: true },
  },
  {
    name: 'Williamsburg Bridge',
    mainSpan: 488,
    a: [40.7128, -73.9775],
    b: [40.714, -73.9625],
    towerH: 104,
    deckH: 41,
    deckW: 34,
    trussH: 12,
    style: 'steel',
    sideSusp: false,
    hang: 16,
    steelHex: 0x8c3a2e,
    deckHex: 0x44464a,
    tower: { legW: 5.5, legD: 6.5, taper: 0.7, struts: [0.2, 0.45, 0.7], xBrace: true },
  },
  {
    name: 'Triborough (RFK) Bridge',
    mainSpan: 421,
    a: [40.7806, -73.9264],
    b: [40.7846, -73.922],
    towerH: 95,
    deckH: 41,
    deckW: 24,
    trussH: 7,
    style: 'steel',
    sideSusp: false,
    hang: 14,
    steelHex: 0x8e969c,
    deckHex: 0x44464a,
    tower: { legW: 4.2, legD: 5, taper: 0.8, struts: [0.4, 0.8], xBrace: false },
  },
  {
    name: 'Bronx-Whitestone Bridge',
    mainSpan: 701,
    a: [40.7953, -73.8296],
    b: [40.8068, -73.8304],
    towerH: 115,
    deckH: 41,
    deckW: 24,
    trussH: 4,
    style: 'steel',
    sideSusp: false,
    hang: 14,
    steelHex: 0xc2c7cb,
    deckHex: 0x44464a,
    tower: { legW: 3.6, legD: 5, taper: 0.8, struts: [0.5], xBrace: false, strutH: 3 },
  },
  {
    name: 'Throgs Neck Bridge',
    mainSpan: 549,
    a: [40.7963, -73.7943],
    b: [40.8103, -73.7924],
    towerH: 110,
    deckH: 43,
    deckW: 26,
    trussH: 7,
    style: 'steel',
    sideSusp: false,
    hang: 14,
    steelHex: 0xa3a9ae,
    deckHex: 0x44464a,
    tower: { legW: 4.2, legD: 5, taper: 0.8, struts: [0.3, 0.6], xBrace: false },
  },
  {
    name: 'George Washington Bridge',
    mainSpan: 1067,
    a: [40.8517, -73.9527],
    b: [40.853, -73.9688],
    towerH: 184,
    deckH: 65,
    deckW: 36,
    trussH: 11,
    style: 'steel',
    sideSusp: false,
    hang: 18,
    steelHex: 0x8d9296,
    deckHex: 0x44464a,
    tower: { legW: 9, legD: 9, taper: 0.62, struts: [0.18, 0.4, 0.62], xBrace: true, lattice: true, strutH: 5 },
  },
  {
    name: 'Verrazzano-Narrows Bridge',
    mainSpan: 1298,
    a: [40.6012, -74.0391],
    b: [40.6138, -74.0473],
    towerH: 211,
    deckH: 69,
    deckW: 31,
    trussH: 12,
    style: 'steel',
    sideSusp: false,
    hang: 18,
    steelHex: 0xa7adb2,
    deckHex: 0x44464a,
    tower: { legW: 7, legD: 8, taper: 0.7, struts: [0.2, 0.42, 0.65], xBrace: true, strutH: 5 },
  },
];

function buildSuspension(spec, terrain, materials, quality, report) {
  const a = project(...spec.a);
  const b = project(...spec.b);
  const f = makeFrame(a, b);
  const P = new Parts();
  const ctx = newCtx(terrain, f, materials, P);
  ctx.low = quality === 'low';
  const entry = { name: spec.name, requested: { a: spec.a, b: spec.b }, lengthM: Math.round(f.L) };

  const runs = findWaterRuns(terrain, f, 300).sort((x, y) => y[1] - y[0] - (x[1] - x[0]));
  let tA, tB, sA, sB;
  if (runs[0] && runs[0][1] - runs[0][0] >= 120) {
    const [r0, r1] = runs[0];
    // the crossing may run past the sampled margin (the axis endpoint sits in open water): keep the
    // real main-span length and anchor it on the end of the run that is actually bounded by a shore
    const loOpen = r0 <= -290;
    const hiOpen = r1 >= f.L + 290;
    const span = Math.min(spec.mainSpan ?? Infinity, r1 - r0 - 30);
    if (loOpen && !hiOpen) {
      tB = r1 - 15;
      tA = tB - span;
    } else if (hiOpen && !loOpen) {
      tA = r0 + 15;
      tB = tA + span;
    } else {
      const c = loOpen && hiOpen ? f.L / 2 : (r0 + r1) / 2;
      tA = c - span / 2;
      tB = c + span / 2;
    }
    const side = clamp(0.28 * (tB - tA), 100, 500);
    // walk outward from each tower to the first land, then keep at least a side span's length
    const landEnd = (from, dir) => {
      let l0 = 0;
      while (l0 < 1500 && !isLandAt(terrain, f, from + dir * l0, 0)) l0 += 10;
      let l = Math.max(l0 + 40, side);
      while (l < 1800 && !isLandAt(terrain, f, from + dir * l, 0)) l += 20;
      return from + dir * l;
    };
    sA = landEnd(tA, -1);
    sB = landEnd(tB, 1);
    entry.water = [Math.round(r0), Math.round(r1)];
    entry.deckEnds = [Math.round(sA), Math.round(sB)];
    entry.adjusted =
      !isLandAt(terrain, f, 0) || !isLandAt(terrain, f, f.L) || Math.abs(sA) > 40 || Math.abs(sB - f.L) > 40;
    entry.note = entry.adjusted
      ? 'axis endpoints not on the shore; towers placed across the longest water crossing (real main span length where known), deck ends walked to land'
      : 'endpoints already on land at the shore';
  } else {
    tA = f.L * 0.2;
    tB = f.L * 0.8;
    sA = 0;
    sB = f.L;
    entry.adjusted = false;
    entry.note = 'no water crossing found on the mask (or no mask); towers at 20% and 80% of the axis';
  }
  entry.towerSpacingM = Math.round(tB - tA);
  const endY = spec.endY ?? Math.max(10, spec.deckH * 0.35);
  const profile = [[sA, endY], [tA, spec.deckH], [tB, spec.deckH], [sB, endY]];

  const cz = spec.style === 'gothic' ? spec.deckW / 2 + 1.5 : spec.deckW / 2 + (spec.tower.legW * 1.1) / 2 + 1;
  const towerTop = spec.towerH + 1.5;

  // towers
  for (const sx of [tA, tB]) {
    if (spec.style === 'gothic') gothicTower(ctx, sx, spec);
    else steelTower(ctx, sx, spec, cz);
  }

  // deck, panels, piers
  addDeck(ctx, profile, { ...spec, noPierZones: [[tA - 30, tB + 30]] });

  // anchorages
  for (const [s, dir] of [[sA, -1], [sB, 1]]) {
    ctx.P.column(s + dir * 14, 0, 28, spec.deckW + 12, 0, endY + 9, spec.stoneHex ?? 0x9b9890);
  }

  // main cables (three tubes per side, parabolic main span, shallow side spans) and hangers
  const mid = spec.deckH + 4;
  const cableY = {
    main: (s) => {
      const u = (s - tA) / (tB - tA);
      return mid + (towerTop - mid) * (2 * u - 1) ** 2;
    },
    sideA: (s) => {
      const u = (s - sA) / (tA - sA);
      return lerp(endY + 8, towerTop, u) - 0.03 * (tA - sA) * (1 - (2 * u - 1) ** 2);
    },
    sideB: (s) => {
      const u = (s - tB) / (sB - tB);
      return lerp(towerTop, endY + 8, u) - 0.03 * (sB - tB) * (1 - (2 * u - 1) ** 2);
    },
  };
  const cableHex = 0x3b3e43;
  const tubeSegs = quality === 'low' ? 24 : 48;
  for (const side of [-1, 1]) {
    const z = side * cz;
    for (const [fn, s0, s1] of [[cableY.sideA, sA, tA], [cableY.main, tA, tB], [cableY.sideB, tB, sB]]) {
      const pts = [];
      const n = 24;
      for (let i = 0; i <= n; i++) {
        const s = lerp(s0, s1, i / n);
        pts.push(new THREE.Vector3(s, fn(s), z));
      }
      ctx.P.add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), tubeSegs, spec.deckW > 30 ? 0.9 : 0.6, 4, false), cableHex);
    }
    // hangers
    const hang = spec.hang * (quality === 'low' ? 2 : 1);
    const zd = side * (spec.deckW / 2);
    const hangSpan = (fn, s0, s1) => {
      for (let s = s0 + hang; s < s1 - hang * 0.5; s += hang) {
        ctx.lines.push(s, fn(s), z, s, profileY(profile, s) + 1, zd);
      }
    };
    hangSpan(cableY.main, tA, tB);
    if (spec.sideSusp) {
      hangSpan(cableY.sideA, sA, tA);
      hangSpan(cableY.sideB, tB, sB);
    }
    // diagonal stays fanning out from the tower tops (Brooklyn Bridge)
    if (spec.stays) {
      for (const [sx, dirs] of [[tA, [1, -1]], [tB, [1, -1]]]) {
        for (const dir of dirs) {
          const reach = dir === 1 ? (tB - tA) * 0.42 : (sx === tA ? tA - sA : sB - tB) * 0.85;
          const sign = sx === tA ? 1 : -1;
          for (let d = 14; d < reach; d += 14) {
            const s = sx + dir * sign * d;
            ctx.lines.push(sx, towerTop - 2, z, s, profileY(profile, s) + 1, zd);
          }
        }
      }
    }
  }

  report.push(entry);
  return finishBridge(ctx, spec, spec.name);
}

// ---------------------------------------------------------------------------------------------
// Queensboro Bridge (cantilever truss)
// ---------------------------------------------------------------------------------------------

function buildQueensboro(terrain, materials, quality, report) {
  const spec = {
    name: 'Queensboro Bridge',
    a: [40.7569, -73.9608],
    b: [40.7518, -73.9466],
    deckW: 30,
    deckH: 36,
    trussH: 5,
    steelHex: 0xa9adb0,
    deckHex: 0x45474b,
    pierGap: 36,
  };
  const f = makeFrame(project(...spec.a), project(...spec.b));
  const P = new Parts();
  const ctx = newCtx(terrain, f, materials, P);
  const entry = { name: spec.name, requested: { a: spec.a, b: spec.b }, lengthM: Math.round(f.L) };
  const runs = findWaterRuns(terrain, f, 400).filter((r) => r[1] - r[0] >= 80);
  let sA = 0,
    sB = f.L;
  const shoreRuns = runs.length ? runs : [[f.L * 0.25, f.L * 0.45], [f.L * 0.55, f.L * 0.8]];
  if (runs.length) {
    sA = Math.min(0, runs[0][0] - 260);
    sB = Math.max(f.L, runs[runs.length - 1][1] + 260);
    entry.water = runs.map((r) => [Math.round(r[0]), Math.round(r[1])]);
    entry.adjusted = Math.abs(sA) > 40 || Math.abs(sB - f.L) > 40;
    entry.note = 'cantilever spans placed over each water crossing found on the mask';
  } else {
    entry.adjusted = false;
    entry.note = 'no water crossing found on the mask; spans placed at 25-45% and 55-80% of the axis';
  }
  const deckH = spec.deckH;
  const endY = 9;
  const first = shoreRuns[0][0] - 20,
    last = shoreRuns[shoreRuns.length - 1][1] + 20;
  const profile = [[sA, endY], [first, deckH], [last, deckH], [sB, endY]];
  addDeck(ctx, profile, spec);

  const peak = 34,
    mid = 11;
  const T = (s) => {
    let t = 0;
    for (let i = 0; i < shoreRuns.length; i++) {
      const r0 = shoreRuns[i][0] - 20,
        r1 = shoreRuns[i][1] + 20;
      if (s >= r0 && s <= r1) {
        const u = (s - r0) / (r1 - r0);
        t = Math.max(t, mid + (peak - mid) * Math.abs(2 * u - 1) ** 2.2);
      }
      if (i + 1 < shoreRuns.length) {
        const n0 = shoreRuns[i][1] + 20,
          n1 = shoreRuns[i + 1][0] - 20;
        if (s > n0 && s < n1) t = Math.max(t, peak * 0.72);
      }
    }
    if (s < first) t = Math.max(t, Math.max(3, peak * 0.72 * (1 - (first - s) / 170)));
    if (s > last) t = Math.max(t, Math.max(3, peak * 0.72 * (1 - (s - last) / 170)));
    return t;
  };
  const panel = quality === 'low' ? 24 : 12;
  const steel = spec.steelHex;
  const n = Math.ceil((sB - sA) / panel);
  for (const side of [-1, 1]) {
    const z = (side * spec.deckW) / 2;
    for (let k = 0; k < n; k++) {
      const s0 = sA + k * panel,
        s1 = Math.min(sB, s0 + panel);
      const yd0 = profileY(profile, s0),
        yd1 = profileY(profile, s1);
      const yt0 = yd0 + T(s0),
        yt1 = yd1 + T(s1);
      P.bar(s0, yt0, z, s1, yt1, z, 1.7, steel);
      P.bar(s0, yd0, z, s1, yd1, z, 1.2, steel);
      if (T(s0) > 2) P.bar(s0, yd0, z, s0, yt0, z, 0.9, steel);
      if (k % 2 === 0) P.bar(s0, yd0, z, s1, yt1, z, 0.8, steel);
      else P.bar(s0, yt0, z, s1, yd1, z, 0.8, steel);
      if (side === 1 && k % 3 === 0 && T(s0) > 6) P.bar(s0, yt0, -z, s0, yt0, z, 0.7, steel);
    }
  }
  // big piers where the spans meet the shores
  for (const [r0, r1] of shoreRuns) {
    for (const s of [r0 - 5, r1 + 5]) P.column(s, 0, 8, spec.deckW + 8, -6, deckH - 1, 0x8e8c86);
  }
  report.push(entry);
  return finishBridge(ctx, spec, spec.name);
}

// ---------------------------------------------------------------------------------------------
// Hell Gate Bridge (steel through-arch)
// ---------------------------------------------------------------------------------------------

function buildHellGate(terrain, materials, quality, report) {
  const spec = {
    name: 'Hell Gate Bridge',
    a: [40.782, -73.922],
    b: [40.7787, -73.9177],
    deckW: 18,
    deckH: 41,
    trussH: 3,
    steelHex: 0x6d5d57,
    deckHex: 0x3f3f43,
    pierGap: 34,
  };
  const f = makeFrame(project(...spec.a), project(...spec.b));
  const P = new Parts();
  const ctx = newCtx(terrain, f, materials, P);
  const entry = { name: spec.name, requested: { a: spec.a, b: spec.b }, lengthM: Math.round(f.L) };
  const runs = findWaterRuns(terrain, f, 300).sort((x, y) => y[1] - y[0] - (x[1] - x[0]));
  let r0, r1;
  if (runs[0] && runs[0][1] - runs[0][0] >= 120) {
    [r0, r1] = runs[0];
    entry.water = [Math.round(r0), Math.round(r1)];
    entry.adjusted = !isLandAt(terrain, f, 0) || !isLandAt(terrain, f, f.L);
    entry.note = 'arch springing from the shoreline of the longest water crossing';
  } else {
    r0 = f.L * 0.2;
    r1 = f.L * 0.8;
    entry.adjusted = false;
    entry.note = 'no water crossing found on the mask; arch at 20-80% of the axis';
  }
  const sA = clamp(Math.min(0, r0 - 260), r0 - 600, r0 - 120);
  const sB = clamp(Math.max(f.L, r1 + 260), r1 + 120, r1 + 600);
  const deckH = spec.deckH;
  const profile = [[sA, 9], [r0 - 25, deckH], [r1 + 25, deckH], [sB, 9]];
  addDeck(ctx, profile, { ...spec, noPierZones: [[r0 - 10, r1 + 10]] });
  const steel = spec.steelHex;
  const a0 = r0 - 12,
    a1 = r1 + 12;
  const spring = 14,
    crown = 84;
  const top = (s) => {
    const u = (s - a0) / (a1 - a0);
    return spring + (crown - spring) * (1 - (2 * u - 1) ** 2);
  };
  const depth = (s) => {
    const u = (s - a0) / (a1 - a0);
    return 4 + 8 * (1 - (2 * u - 1) ** 2);
  };
  const panel = quality === 'low' ? 24 : 12;
  const n = Math.max(2, Math.round((a1 - a0) / panel));
  for (const side of [-1, 1]) {
    const z = side * (spec.deckW / 2 - 1.5);
    for (let k = 0; k < n; k++) {
      const s0 = lerp(a0, a1, k / n),
        s1 = lerp(a0, a1, (k + 1) / n);
      const t0 = top(s0),
        t1 = top(s1);
      const b0 = t0 - depth(s0),
        b1 = t1 - depth(s1);
      P.bar(s0, t0, z, s1, t1, z, 2.2, steel);
      P.bar(s0, b0, z, s1, b1, z, 2.2, steel);
      P.bar(s0, b0, z, s0, t0, z, 1, steel);
      if (k % 2 === 0) P.bar(s0, b0, z, s1, t1, z, 0.9, steel);
      else P.bar(s0, t0, z, s1, b1, z, 0.9, steel);
      // hangers/posts between arch and deck
      if (t0 > deckH + 1) P.bar(s0, t0, z, s0, deckH, z, 1, steel);
      else P.bar(s0, t0, z, s0, deckH - 1, z, 1, steel);
    }
  }
  // stone towers at the ends of the arch
  for (const [s, dir] of [[a0, -1], [a1, 1]]) {
    P.frustum(s + dir * 10, 0, 26, spec.deckW + 14, 20, spec.deckW + 10, -6, 56, 0x9a968c);
    P.column(s + dir * 10, 0, 22, spec.deckW + 12, 56, 59, 0x8a867c);
  }
  report.push(entry);
  return finishBridge(ctx, spec, spec.name);
}

// ---------------------------------------------------------------------------------------------
// Statue of Liberty
// ---------------------------------------------------------------------------------------------

function buildStatue(quality, flameMat) {
  const g = new THREE.Group();
  g.name = 'Statue of Liberty';
  const P = new Parts();
  const seg = quality === 'low' ? 8 : 12;

  // Fort Wood: eleven-point star
  const star = (outer, inner) => {
    const s = new THREE.Shape();
    for (let i = 0; i < 22; i++) {
      const a = (i / 22) * Math.PI * 2;
      const r = i % 2 === 0 ? outer : inner;
      if (i === 0) s.moveTo(Math.cos(a) * r, Math.sin(a) * r);
      else s.lineTo(Math.cos(a) * r, Math.sin(a) * r);
    }
    s.closePath();
    return s;
  };
  const slab = (shape, h, y, hex) => {
    const geo = new THREE.ExtrudeGeometry(shape, { depth: h, bevelEnabled: false });
    geo.rotateX(-Math.PI / 2);
    geo.translate(0, y, 0);
    P.add(geo, hex);
  };
  slab(star(66, 50), 8, 0, 0x8f8678);
  slab(star(58, 44), 3, 8, 0xa39b88);
  P.add(new THREE.CylinderGeometry(33, 36, 0.6, 24), 0x66915a, new THREE.Matrix4().makeTranslation(0, 11.2, 0));

  // pedestal (granite): terraced base, shaft, loggia, cornice
  P.frustum(0, 0, 32, 32, 25, 25, 11, 25, 0xaaa597);
  P.column(0, 0, 21, 21, 25, 33, 0xb4afa0);
  P.column(0, 0, 17, 17, 33, 39, 0x938e82);
  for (const [x, z] of [[-7.5, -7.5], [7.5, -7.5], [7.5, 7.5], [-7.5, 7.5]]) P.column(x, z, 1.6, 1.6, 33, 39, 0xc0bbac);
  P.column(0, 0, 20, 20, 39, 42, 0xb8b3a4);
  P.column(0, 0, 14, 14, 42, 47, 0xaaa597);

  // statue (verdigris). Local frame: facing -Z, statue's right hand on +X.
  const Y0 = 47;
  const green = 0x6aaa98;
  const robe = [
    [0.01, 0],
    [7.4, 0],
    [7.0, 1.5],
    [6.4, 3.5],
    [6.2, 10],
    [5.6, 17],
    [5.2, 22],
    [5.6, 26],
    [4.6, 29],
    [2.2, 31],
    [1.7, 32.2],
  ].map(([r, y]) => new THREE.Vector2(r, Y0 + y));
  P.add(new THREE.LatheGeometry(robe, seg), green);
  P.add(new THREE.SphereGeometry(2.5, seg, 6), green, new THREE.Matrix4().makeTranslation(0, Y0 + 34.2, 0));
  // crown rays
  for (let i = 0; i < 7; i++) {
    const phi = ((i - 3) / 3) * (105 * Math.PI) / 180;
    const e = (38 * Math.PI) / 180;
    const dx = Math.sin(phi) * Math.cos(e),
      dy = Math.sin(e),
      dz = -Math.cos(phi) * Math.cos(e);
    const c = new THREE.Vector3(0, Y0 + 35.6, 0);
    P.rod(c.x + dx * 2.2, c.y + dy * 2.2, c.z + dz * 2.2, c.x + dx * 6, c.y + dy * 6, c.z + dz * 6, 0.35, green, 4);
  }
  // raised right arm, torch
  P.rod(4.2, Y0 + 28, 0, 5.4, Y0 + 40, -0.4, 1.3, green, 6);
  P.add(new THREE.SphereGeometry(1.2, 6, 5), green, new THREE.Matrix4().makeTranslation(5.4, Y0 + 40.6, -0.4));
  P.rod(5.4, Y0 + 40.6, -0.4, 5.4, Y0 + 43.2, -0.4, 0.7, green, 6);
  P.add(new THREE.CylinderGeometry(2.3, 1.2, 0.7, 10), 0xb5902a, new THREE.Matrix4().makeTranslation(5.4, Y0 + 43.4, -0.4));
  // left arm with the tablet
  P.rod(-4.2, Y0 + 27, -0.5, -4.8, Y0 + 24.5, -3.4, 1.3, green, 6);
  _q.setFromAxisAngle(new THREE.Vector3(1, 0, 0), 0.35);
  _m.compose(_p.set(-4.4, Y0 + 24, -3.9), _q, _s.set(3.8, 6.8, 0.9));
  P.add(UNIT_BOX, 0x7db8a6, _m);
  // sandals / base ring
  P.add(new THREE.CylinderGeometry(7.2, 7.4, 1.2, seg), 0x5f9686, new THREE.Matrix4().makeTranslation(0, Y0 + 0.4, 0));

  const solid = P.mesh(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.62, metalness: 0.25, flatShading: true }));
  g.add(solid);
  const flame = new THREE.Mesh(new THREE.ConeGeometry(1.35, 3.0, 8), flameMat);
  flame.position.set(5.4, Y0 + 43.8 + 1.5, -0.4);
  g.add(flame);
  return g;
}

// ---------------------------------------------------------------------------------------------
// Small extras
// ---------------------------------------------------------------------------------------------

function buildUnisphere(quality) {
  const g = new THREE.Group();
  g.name = 'Unisphere';
  const R = 20;
  const cy = 24;
  const P = new Parts();
  P.add(new THREE.CylinderGeometry(35, 36, 0.8, 32), 0x4a86a8, new THREE.Matrix4().makeTranslation(0, 0.4, 0));
  P.add(new THREE.CylinderGeometry(3.5, 5, 9, 8), 0x8e8e8a, new THREE.Matrix4().makeTranslation(0, 4.5, 0));
  P.add(new THREE.CylinderGeometry(6, 6.5, 1.2, 10), 0x9a9a95, new THREE.Matrix4().makeTranslation(0, 9, 0));
  const solid = P.mesh(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, metalness: 0.1 }));
  g.add(solid);
  // lattice: latitude and longitude rings
  const pts = [];
  const seg = quality === 'low' ? 24 : 40;
  for (let lat = -60; lat <= 60; lat += 20) {
    const y = Math.sin((lat * Math.PI) / 180) * R,
      r = Math.cos((lat * Math.PI) / 180) * R;
    for (let i = 0; i < seg; i++) {
      const a0 = (i / seg) * Math.PI * 2,
        a1 = ((i + 1) / seg) * Math.PI * 2;
      pts.push(Math.cos(a0) * r, cy + y, Math.sin(a0) * r, Math.cos(a1) * r, cy + y, Math.sin(a1) * r);
    }
  }
  for (let lon = 0; lon < 180; lon += 30) {
    const c = Math.cos((lon * Math.PI) / 180),
      s = Math.sin((lon * Math.PI) / 180);
    for (let i = 0; i < seg; i++) {
      const a0 = (i / seg) * Math.PI * 2,
        a1 = ((i + 1) / seg) * Math.PI * 2;
      pts.push(
        Math.cos(a0) * R * c, cy + Math.sin(a0) * R, Math.cos(a0) * R * s,
        Math.cos(a1) * R * c, cy + Math.sin(a1) * R, Math.cos(a1) * R * s,
      );
    }
  }
  const lg = new THREE.BufferGeometry();
  lg.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  g.add(new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ color: 0xaab2ba })));
  const shell = new THREE.Mesh(
    new THREE.SphereGeometry(R * 0.985, 16, 12),
    new THREE.MeshStandardMaterial({ color: 0x6f8aa6, roughness: 0.3, metalness: 0.7, transparent: true, opacity: 0.32, depthWrite: false }),
  );
  shell.position.y = cy;
  g.add(shell);
  const ringMat = new THREE.MeshStandardMaterial({ color: 0xb4bbc2, roughness: 0.4, metalness: 0.8 });
  [[27, 0.2, 0.3], [31, 1.1, -0.2], [35, 2.0, 0.5]].forEach(([r, ry, rx], i) => {
    const ring = new THREE.Mesh(new THREE.TorusGeometry(r, 0.4, 4, 48), ringMat);
    ring.position.y = cy;
    ring.rotation.set(Math.PI / 2 + rx * 0.4, ry + i, 0);
    g.add(ring);
  });
  return g;
}

function stadiumFieldTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = '#7b5a3a';
  g.fillRect(0, 0, 256, 256);
  g.fillStyle = '#3f7a38';
  g.beginPath();
  g.arc(128, 128, 118, 0, Math.PI * 2);
  g.fill();
  for (let i = 0; i < 16; i++) {
    g.fillStyle = i % 2 ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.05)';
    g.fillRect(i * 16, 0, 16, 256);
  }
  g.fillStyle = '#b08358';
  g.beginPath();
  g.moveTo(128, 232);
  g.lineTo(188, 172);
  g.lineTo(128, 112);
  g.lineTo(68, 172);
  g.closePath();
  g.fill();
  g.fillStyle = '#4c8a43';
  g.beginPath();
  g.moveTo(128, 214);
  g.lineTo(170, 172);
  g.lineTo(128, 130);
  g.lineTo(86, 172);
  g.closePath();
  g.fill();
  g.fillStyle = '#f2f2ee';
  for (const [x, y] of [[128, 222], [178, 172], [128, 122], [78, 172]]) g.fillRect(x - 4, y - 4, 8, 8);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function buildCitiField(quality) {
  const g = new THREE.Group();
  g.name = 'Citi Field';
  const seg = quality === 'low' ? 32 : 56;
  const fieldTex = stadiumFieldTexture();
  const field = new THREE.Mesh(
    new THREE.CircleGeometry(76, seg),
    new THREE.MeshStandardMaterial({ map: fieldTex, roughness: 0.95 }),
  );
  field.rotation.x = -Math.PI / 2;
  field.position.y = 0.7;
  g.add(field);

  const parts = new Parts();
  const lathe = (pts, hex) => parts.add(new THREE.LatheGeometry(pts.map(([r, y]) => new THREE.Vector2(r, y)), seg), hex);
  lathe([[76, 0.6], [80, 2], [92, 13], [93, 13]], 0x1f4a8c); // lower bowl
  lathe([[93, 13], [97, 13.4]], 0x9a9a98); // concourse
  lathe([[97, 14], [104, 24], [110, 32]], 0x2a5aa6); // upper bowl
  lathe([[119, 0], [119, 30], [113, 36]], 0x9b5b3c); // brick facade
  lathe([[113, 36], [110, 34]], 0x8a8a88);
  // outfield wall
  lathe([[76, 0.6], [76, 3.5]], 0x1c3a2a);
  const solid = parts.mesh(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0.05, side: THREE.DoubleSide }));
  g.add(solid);

  // roof canopy over about three quarters of the bowl
  const roof = new THREE.Mesh(
    new THREE.RingGeometry(94, 114, seg, 1, 0.4, Math.PI * 1.6),
    new THREE.MeshStandardMaterial({ color: 0x6d7580, roughness: 0.6, metalness: 0.3, side: THREE.DoubleSide }),
  );
  roof.rotation.x = -Math.PI / 2;
  roof.position.y = 33.5;
  g.add(roof);

  // light towers
  const lights = new Parts();
  for (let i = 0; i < 4; i++) {
    const a = ((i + 0.5) / 4) * Math.PI * 2;
    const x = Math.cos(a) * 104,
      z = Math.sin(a) * 104;
    lights.rod(x, 0, z, x, 62, z, 0.8, 0xb0b4b8, 5);
    lights.box(x, 62, z, 9, 5, 1.6, 0xe9eaea, -a);
  }
  g.add(lights.mesh(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.4 })));
  return g;
}

function buildStacks(positions, materials) {
  const g = new THREE.Group();
  g.name = 'Stacks';
  const P = new Parts();
  const stack = (x, z, h, r0, bands, red, white) => {
    const bh = h / bands;
    for (let i = 0; i < bands; i++) {
      const y0 = i * bh,
        y1 = (i + 1) * bh;
      const ra = lerp(r0, r0 * 0.5, y0 / h),
        rb = lerp(r0, r0 * 0.5, y1 / h);
      const band = bands - 1 - i; // top band red
      _m.makeTranslation(x, (y0 + y1) / 2, z);
      P.add(new THREE.CylinderGeometry(rb, ra, bh, 12, 1), band % 2 === 0 ? red : white, _m);
    }
    _m.makeTranslation(x, h + 1.2, z);
    P.add(new THREE.SphereGeometry(0.9, 6, 4), 0xff3a2a, _m);
  };
  for (const s of positions) stack(s.x, s.z, s.h, s.r, s.bands ?? 5, s.red ?? 0xc23a2c, s.white ?? 0xf1efe9);
  g.add(P.mesh(materials.solid));
  return g;
}

function buildWaterTower(P, x, z, h) {
  const wood = 0x7a6248,
    steel = 0x6a6e72;
  for (const [dx, dz] of [[-2.8, -2.8], [2.8, -2.8], [2.8, 2.8], [-2.8, 2.8]]) P.rod(x + dx, 0, z + dz, x + dx * 0.85, h, z + dz * 0.85, 0.28, steel, 4);
  P.bar(x - 2.4, h * 0.5, z - 2.4, x + 2.4, h * 0.5, z + 2.4, 0.2, steel);
  P.bar(x + 2.4, h * 0.5, z - 2.4, x - 2.4, h * 0.5, z + 2.4, 0.2, steel);
  _m.makeTranslation(x, h + 3.2, z);
  P.add(new THREE.CylinderGeometry(4.2, 4.2, 6.4, 12, 1), wood, _m);
  _m.makeTranslation(x, h + 7.4, z);
  P.add(new THREE.ConeGeometry(4.6, 2.4, 12), 0x5a4a38, _m);
}

// ---------------------------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------------------------

export function createLandmarks(terrain, { quality = 'high' } = {}) {
  const root = new THREE.Group();
  root.name = 'landmarks';
  const report = [];
  const materials = {
    solid: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, metalness: 0.3 }),
    truss: new THREE.MeshStandardMaterial({
      map: makeTrussTexture(),
      alphaTest: 0.5,
      side: THREE.DoubleSide,
      roughness: 0.65,
      metalness: 0.4,
    }),
  };
  const flameMat = new THREE.MeshStandardMaterial({
    color: 0xffc23a,
    emissive: 0xffa21a,
    emissiveIntensity: 1.6,
    roughness: 0.4,
  });

  for (const spec of SUSPENSION_BRIDGES) root.add(buildSuspension(spec, terrain, materials, quality, report));
  root.add(buildQueensboro(terrain, materials, quality, report));
  root.add(buildHellGate(terrain, materials, quality, report));

  // Statue of Liberty on Liberty Island, facing south-east
  const lib = project(40.6892, -74.0445);
  const statue = buildStatue(quality, flameMat);
  statue.position.set(lib.x, 0, lib.z);
  statue.rotation.y = -(3 * Math.PI) / 4;
  root.add(statue);

  // Flushing Meadows
  const uni = project(40.7464, -73.8448);
  const unisphere = buildUnisphere(quality);
  unisphere.position.set(uni.x, 0, uni.z);
  root.add(unisphere);
  const citi = project(40.7571, -73.8458);
  const citiField = buildCitiField(quality);
  citiField.position.set(citi.x, 0, citi.z);
  root.add(citiField);

  // Ravenswood "Big Allis" stacks: four striped stacks of about 150 m in a row along the river
  const rav = project(40.7593, -73.9454);
  const along = (29 * Math.PI) / 180;
  const stacks = [];
  for (let i = 0; i < 4; i++) {
    const o = (i - 1.5) * 34;
    stacks.push({ x: rav.x + Math.sin(along) * o, z: rav.z - Math.cos(along) * o, h: 150, r: 6 });
  }
  root.add(buildStacks(stacks, materials));

  // a few more stacks and elevated water tanks, only where the mask says land
  const extras = [];
  for (const [lat, lon, h, r] of [[40.8071, -73.8821, 85, 3.4], [40.7312, -73.9742, 110, 4.2], [40.6455, -74.0166, 70, 3]]) {
    const p = project(lat, lon);
    if (terrain.isLand(p.x, p.z) && !terrain.isWater(p.x, p.z)) extras.push({ x: p.x, z: p.z, h, r, bands: 4, red: 0x9a9a98, white: 0xdad8d2 });
  }
  if (extras.length) root.add(buildStacks(extras, materials));
  const towers = new Parts();
  let nTowers = 0;
  for (const [lat, lon, h] of [[40.7425, -73.9482, 26], [40.811, -73.883, 24], [40.7305, -73.954, 28], [40.6925, -73.9225, 25]]) {
    const p = project(lat, lon);
    if (terrain.isLand(p.x, p.z) && !terrain.isWater(p.x, p.z)) {
      buildWaterTower(towers, p.x, p.z, h);
      nTowers++;
    }
  }
  if (nTowers) root.add(towers.mesh(materials.solid));

  root.userData.report = report;
  return { object: root, report };
}
