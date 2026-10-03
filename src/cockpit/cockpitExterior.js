// Exterior airframe parts of the Cessna 172SP that are visible from the cockpit
// (cowling, spinner and propeller, wings, struts, landing gear, fuselage skin, tail).
// Body frame: -Z forward, +Y up, +X right, origin at the CG. Only used by cockpit.js.
import * as THREE from 'three';
import {
  D2R,
  Merger,
  extrudeXZ,
  extrudeZY,
  loft,
  ringSideAtY,
  ringTopAtX,
  rrRing,
  sampleStations,
  xf,
} from './cockpitKit.js';

export const HUB = new THREE.Vector3(0, -0.05, -2.25);
export const PROP_RADIUS = 0.9525;

const COWL = [
  { z: -1.15, hw: 0.52, top: 0.27, bot: -0.4, r: 0.33 },
  { z: -1.6, hw: 0.49, top: 0.25, bot: -0.37, r: 0.31 },
  { z: -1.95, hw: 0.43, top: 0.21, bot: -0.32, r: 0.3 },
  { z: -2.185, hw: 0.34, top: 0.15, bot: -0.26, r: 0.26 },
  { z: -2.205, hw: 0.31, top: 0.135, bot: -0.245, r: 0.24 },
];
const COWL_ZS = [-1.15, -1.3, -1.45, -1.55, -1.7, -1.85, -1.98, -2.1, -2.185, -2.205];

const SKIN = [
  { z: -1.15, hw: 0.56, top: 0.3, bot: -0.74, r: 0.2 },
  { z: -1.0, hw: 0.59, top: 0.325, bot: -0.78, r: 0.2 },
  { z: -0.62, hw: 0.6, top: 0.8, bot: -0.78, r: 0.16 },
  { z: -0.5, hw: 0.6, top: 0.915, bot: -0.78, r: 0.1 },
  { z: 0.95, hw: 0.6, top: 0.92, bot: -0.78, r: 0.1 },
  { z: 1.35, hw: 0.57, top: 0.8, bot: -0.75, r: 0.16 },
  { z: 1.9, hw: 0.45, top: 0.62, bot: -0.68, r: 0.22 },
  { z: 2.8, hw: 0.32, top: 0.5, bot: -0.5, r: 0.24 },
  { z: 4.5, hw: 0.14, top: 0.3, bot: -0.12, r: 0.11 },
  { z: 5.75, hw: 0.05, top: 0.26, bot: 0.04, r: 0.04 },
];

const WING = {
  rootX: 0.56,
  zLE: -0.62,
  chord: 1.5,
  yLow: 0.88,
  span: 4.94, // local x from root to tip
  dihedral: 1.7 * D2R,
  hinge: 0.74, // flap/aileron hinge as a chord fraction
};

function sectionRing(stations, z) {
  const s = sampleStations(stations, z);
  return rrRing(s.hw, s.top, s.bot, s.r, z, 4);
}

function loftStations(stations, zs) {
  return loft(zs.map((z) => sectionRing(stations, z)), { crease: 0.55 });
}

/** NACA 4-digit style section; returns metres relative to the chord line. */
function airfoil(t) {
  const c = WING.chord;
  const tc = 0.09;
  const yt = 5 * tc * (0.2969 * Math.sqrt(t) - 0.126 * t - 0.3516 * t * t + 0.2843 * t ** 3 - 0.1015 * t ** 4) * c;
  const m = 0.015;
  const p = 0.4;
  const yc = (t < p ? (m / (p * p)) * (2 * p * t - t * t) : (m / ((1 - p) ** 2)) * (1 - 2 * p + 2 * p * t - t * t)) * c;
  return { up: yc + yt, lo: yc - yt };
}

const LOW_MIN = (() => {
  let m = Infinity;
  for (let i = 0; i <= 40; i++) m = Math.min(m, airfoil(i / 40).lo);
  return m;
})();

function taper(x) {
  const t0 = 4.64;
  if (x <= t0) return 1;
  const u = (x - t0) / (WING.span - t0);
  return Math.max(0.35, Math.sqrt(1 - u * u * 0.9));
}

/** Wing section ring at local x for the chord range [t0, t1]; points in wing-group space. */
function wingRing(x, t0, t1, pivot = null) {
  const s = taper(x);
  const zLE = WING.zLE + (1 - s) * 0.25 * WING.chord;
  const N = 12;
  const upper = [];
  const lower = [];
  for (let i = 0; i <= N; i++) {
    const f = (1 - Math.cos((Math.PI * i) / N)) / 2;
    const t = t0 + (t1 - t0) * f;
    const a = airfoil(t);
    const z = zLE + t * WING.chord * s;
    upper.push([z, (a.up - LOW_MIN) * s + (1 - s) * 0.07]);
    lower.push([z, (a.lo - LOW_MIN) * s + (1 - s) * 0.07]);
  }
  const pts = [];
  for (let i = 0; i <= N; i++) pts.push(upper[i]);
  for (let i = N; i >= 0; i--) {
    if (i === N && t1 >= 0.999) continue;
    if (i === 0 && t0 <= 0.001) continue;
    pts.push(lower[i]);
  }
  const [pz, py] = pivot ?? [0, 0];
  return pts.map(([z, y]) => new THREE.Vector3(x, y - py, z - pz));
}

function wingPiece(xs, t0, t1, pivot = null) {
  return loft(xs.map((x) => wingRing(x, t0, t1, pivot)), { crease: 0.7 });
}

function range(a, b, n) {
  return Array.from({ length: n + 1 }, (_, i) => a + ((b - a) * i) / n);
}

function bladeGeometry(r0, r1) {
  const samples = 8;
  const w = (r) => 0.088 - 0.034 * ((r - 0.1) / (PROP_RADIUS - 0.1));
  const shape = new THREE.Shape();
  const rs = range(r0, r1, samples);
  shape.moveTo(rs[0], 0.4 * w(rs[0]));
  for (const r of rs) shape.lineTo(r, 0.4 * w(r));
  for (const r of [...rs].reverse()) shape.lineTo(r, -0.6 * w(r));
  shape.closePath();
  const g = new THREE.ExtrudeGeometry(shape, { depth: 0.009, bevelEnabled: false, curveSegments: 2 });
  g.translate(0, 0, -0.0045);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const r = p.getX(i);
    const a = (38 - 24 * Math.min(1, (r - 0.1) / (PROP_RADIUS - 0.1))) * D2R;
    const y = p.getY(i);
    const z = p.getZ(i);
    p.setY(i, y * Math.cos(a) - z * Math.sin(a));
    p.setZ(i, y * Math.sin(a) + z * Math.cos(a));
  }
  g.computeVertexNormals();
  return g;
}

function ribbonGeometry(points) {
  // points: [[xa, ya, xb, yb, z], ...] along z; normal faces +x
  const pos = [];
  for (let i = 0; i < points.length - 1; i++) {
    const [xa0, ya0, xb0, yb0, z0] = points[i];
    const [xa1, ya1, xb1, yb1, z1] = points[i + 1];
    const a0 = [xa0, ya0, z0];
    const b0 = [xb0, yb0, z0];
    const a1 = [xa1, ya1, z1];
    const b1 = [xb1, yb1, z1];
    pos.push(...a0, ...b0, ...a1, ...b0, ...b1, ...a1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  g.computeVertexNormals();
  return g;
}

export function buildExterior(M) {
  const root = new THREE.Group();
  root.name = 'exterior';
  const parts = {};
  const ex = new Merger();
  const castOpts = { cast: true, recv: false };
  const noCast = { cast: false, recv: false };

  // ---------------------------------------------------------------- cowling
  ex.add(loftStations(COWL, COWL_ZS), M.paint, null, castOpts);
  const lines = [];
  const pushLoop = (pts) => {
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      lines.push(a.x, a.y, a.z, b.x, b.y, b.z);
    }
  };
  {
    // transverse cowl split line
    const ring = sectionRing(COWL, -1.55);
    const c = new THREE.Vector3(0, -0.06, -1.55);
    pushLoop(ring.map((p) => p.clone().sub(c).multiplyScalar(1.004).add(c)));
    // oil access door outline on the upper left cowl
    const path = [];
    const topAt = (x, z) => ringTopAtX(sectionRing(COWL, z), x) + 0.0025;
    const x0 = -0.2;
    const x1 = -0.05;
    const z0 = -1.46;
    const z1 = -1.22;
    for (const t of range(0, 1, 6)) path.push(new THREE.Vector3(x0 + (x1 - x0) * t, topAt(x0 + (x1 - x0) * t, z0), z0));
    for (const t of range(0, 1, 6)) path.push(new THREE.Vector3(x1, topAt(x1, z0 + (z1 - z0) * t), z0 + (z1 - z0) * t));
    for (const t of range(0, 1, 6)) path.push(new THREE.Vector3(x1 + (x0 - x1) * t, topAt(x1 + (x0 - x1) * t, z1), z1));
    for (const t of range(0, 1, 6)) path.push(new THREE.Vector3(x0, topAt(x0, z1 + (z0 - z1) * t), z1 + (z0 - z1) * t));
    pushLoop(path);
  }
  const lg = new THREE.BufferGeometry();
  lg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(lines), 3));
  const seam = new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ color: 0x3a3a3c }));
  root.add(seam);

  // cooling inlets either side of the spinner, spinner bulkhead ring
  for (const sx of [-1, 1]) {
    const g = new THREE.CircleGeometry(1, 24);
    g.rotateY(Math.PI);
    ex.add(g, M.inlet, xf([sx * 0.205, -0.075, -2.2065], [0, 0, 0], [0.105, 0.08, 1]), noCast);
  }
  {
    const g = new THREE.RingGeometry(0.1, 0.15, 32);
    g.rotateY(Math.PI);
    ex.add(g, M.aluminium, xf([0, HUB.y, -2.2075]), noCast);
  }

  // ---------------------------------------------------------------- spinner + prop
  const spinnerPts = [
    [0.125, 0],
    [0.122, 0.035],
    [0.108, 0.1],
    [0.082, 0.17],
    [0.048, 0.24],
    [0.016, 0.288],
    [0, 0.3],
  ].map(([r, y]) => new THREE.Vector2(r, y));
  {
    const g = new THREE.LatheGeometry(spinnerPts, 36);
    g.rotateX(-Math.PI / 2);
    ex.add(g, M.spinner, xf([HUB.x, HUB.y, HUB.z]), castOpts);
  }

  const blades = new THREE.Group();
  blades.position.set(HUB.x, HUB.y, HUB.z - 0.03);
  {
    const bm = new Merger();
    const body = bladeGeometry(0.1, 0.8);
    const band = bladeGeometry(0.8, 0.86);
    const tip = bladeGeometry(0.86, PROP_RADIUS);
    for (const rz of [0, Math.PI]) {
      bm.add(body, M.blade, xf([0, 0, 0], [0, 0, rz]), castOpts);
      bm.add(band, M.bladeWhite, xf([0, 0, 0], [0, 0, rz]), castOpts);
      bm.add(tip, M.bladeRed, xf([0, 0, 0], [0, 0, rz]), castOpts);
    }
    bm.build(blades);
  }
  root.add(blades);
  parts.blades = blades;

  const disc = new THREE.Mesh(new THREE.CircleGeometry(PROP_RADIUS, 64), M.propDisc);
  disc.position.set(HUB.x, HUB.y, HUB.z - 0.035);
  disc.renderOrder = 4;
  disc.visible = false;
  root.add(disc);
  parts.disc = disc;

  // ---------------------------------------------------------------- fuselage skin
  // Back faces are culled so the cabin can be seen out of from inside.
  const cabinZs = [-1.15, -1.0, -0.62, -0.5, -0.2, 0.5, 0.95, 1.35];
  ex.add(loftStations(SKIN, cabinZs), M.paint, null, noCast);
  ex.add(loftStations(SKIN, [1.35, 1.9, 2.4, 2.8, 3.6, 4.5, 5.2, 5.75]), M.paint, null, castOpts);

  // cheat-line stripes along both sides
  {
    const stripes = [
      { ya: 0.02, yb: 0.12, mat: M.stripeNavy },
      { ya: 0.13, yb: 0.15, mat: M.stripeRed },
    ];
    const zs = [...range(-1.0, 1.2, 8), ...range(1.4, 5.4, 12)];
    for (const st of stripes) {
      const pts = zs.map((z) => {
        const ring = sectionRing(SKIN, z);
        return [ringSideAtY(ring, st.ya) + 0.0015, st.ya, ringSideAtY(ring, st.yb) + 0.0015, st.yb, z];
      });
      const g = ribbonGeometry(pts);
      ex.add(g, st.mat, null, noCast);
      ex.add(g, st.mat, xf([0, 0, 0], [0, 0, 0], [-1, 1, 1]), noCast);
    }
  }

  // door step (bracket + non-slip plate) under each door
  for (const sx of [-1, 1]) {
    ex.tube(M.aluminium, [sx * 0.58, -0.7, 0.05], [sx * 0.66, -0.84, 0.05], 0.012, 0.012, 8, noCast);
    ex.box(M.nonslip, 0.14, 0.012, 0.2, [sx * 0.69, -0.84, 0.05], [0, 0, 0], { uv: 6, ...noCast });
  }

  // ---------------------------------------------------------------- wings
  const wingGroups = [];
  const wingParts = {};
  for (const sx of [1, -1]) {
    const wg = new THREE.Group();
    wg.position.set(sx * WING.rootX, WING.yLow, 0);
    wg.rotation.z = sx * WING.dihedral;
    wg.scale.x = sx;
    wg.name = sx > 0 ? 'wingRight' : 'wingLeft';
    root.add(wg);
    wingGroups.push(wg);
    const wm = xf([sx * WING.rootX, WING.yLow, 0], [0, 0, sx * WING.dihedral], [sx, 1, 1]);

    const flapX = [0.06, 2.12];
    const ailX = [2.18, 4.42];
    const tipX = [4.42, 4.6, 4.78, WING.span];
    const hingeA = airfoil(WING.hinge);
    const hingeY = ((hingeA.up + hingeA.lo) / 2 - LOW_MIN);
    const hingeZ = WING.zLE + WING.hinge * WING.chord;
    const pivot = [hingeZ, hingeY];

    // fixed structure
    ex.add(wingPiece(range(0, flapX[0], 1), 0, 1), M.paint, wm, castOpts);
    ex.add(wingPiece(range(flapX[0], flapX[1], 6), 0, WING.hinge), M.paint, wm, castOpts);
    ex.add(wingPiece(range(flapX[1], ailX[0], 1), 0, 1), M.paint, wm, castOpts);
    ex.add(wingPiece(range(ailX[0], ailX[1], 8), 0, WING.hinge), M.paint, wm, castOpts);
    ex.add(wingPiece(range(tipX[0], tipX[1], 2), 0, 1), M.paint, wm, castOpts);
    ex.add(wingPiece(range(tipX[1], tipX[2], 2), 0, 1), M.stripeNavy, wm, castOpts);
    ex.add(wingPiece([tipX[2], 4.84, 4.9, 4.93, tipX[3]], 0, 1), M.paint, wm, castOpts);

    // flap and aileron pivot groups
    const flap = new THREE.Group();
    flap.position.set(0, hingeY, hingeZ);
    const flapMesh = new THREE.Mesh(wingPiece(range(flapX[0], flapX[1], 6), WING.hinge, 1, pivot), M.paint);
    flapMesh.castShadow = true;
    flap.add(flapMesh);
    wg.add(flap);

    const ail = new THREE.Group();
    ail.position.set(0, hingeY, hingeZ);
    const ailMesh = new THREE.Mesh(wingPiece(range(ailX[0], ailX[1], 8), WING.hinge, 1, pivot), M.paint);
    ailMesh.castShadow = true;
    ail.add(ailMesh);
    wg.add(ail);

    // navigation light housing
    const nav = new THREE.Mesh(new THREE.SphereGeometry(1, 12, 8), sx > 0 ? M.navGreen : M.navRed);
    nav.scale.set(0.05, 0.045, 0.1);
    nav.position.set(WING.span - 0.02, 0.07, WING.zLE + 0.2);
    wg.add(nav);

    wingParts[sx > 0 ? 'right' : 'left'] = { flap, ail };
  }
  parts.flaps = [wingParts.left.flap, wingParts.right.flap];
  parts.aileronLeft = wingParts.left.ail;
  parts.aileronRight = wingParts.right.ail;

  // ---------------------------------------------------------------- struts and gear
  const dihY = (x) => WING.yLow + (x - WING.rootX) * Math.tan(WING.dihedral);
  for (const sx of [-1, 1]) {
    ex.tube(M.paint, [sx * 0.57, -0.45, -0.15], [sx * 2.6, dihY(2.6) + 0.03, -0.15], 0.014, 0.065, 12, castOpts);
    // spring-steel main gear leg and wheel
    ex.tube(M.gearLeg, [sx * 0.58, -0.55, 0.3], [sx * 1.2, -1.04, 0.35], 0.02, 0.05, 10, castOpts);
    ex.cyl(M.tire, 0.26, 0.26, 0.16, [sx * 1.2, -1.04, 0.35], 'x', 24, castOpts);
    ex.cyl(M.chrome, 0.1, 0.1, 0.19, [sx * 1.2, -1.04, 0.35], 'x', 14, noCast);
    ex.sphere(M.paint, [0.105, 0.26, 0.5], [sx * 1.215, -0.95, 0.32], 20, castOpts);
  }

  const noseSteer = new THREE.Group();
  noseSteer.position.set(0, -1.1, -1.55);
  {
    const nm = new Merger();
    nm.cyl(M.tire, 0.2, 0.2, 0.11, [0, 0, 0], 'x', 20, castOpts);
    nm.cyl(M.chrome, 0.08, 0.08, 0.13, [0, 0, 0], 'x', 12, noCast);
    nm.sphere(M.paint, [0.075, 0.2, 0.28], [0, 0.03, -0.03], 16, castOpts);
    nm.build(noseSteer);
  }
  root.add(noseSteer);
  parts.noseSteer = noseSteer;
  ex.tube(M.chrome, [0, -0.5, -1.27], [0, -1.02, -1.55], 0.028, 0.028, 10, castOpts);

  // ---------------------------------------------------------------- tail
  for (const sx of [-1, 1]) {
    const stab = extrudeXZ(
      [
        [0, 4.85],
        [sx * 1.7, 5.12],
        [sx * 1.7, 5.38],
        [0, 5.4],
      ],
      0.085,
      0.125,
    );
    ex.add(stab, M.paint, null, castOpts);
    const elev = new THREE.Group();
    elev.position.set(0, 0.105, 5.39);
    const eg = extrudeXZ(
      [
        [0, 0],
        [sx * 1.7, -0.01],
        [sx * 1.62, 0.25],
        [0, 0.31],
      ],
      -0.02,
      0.02,
    );
    const em = new THREE.Mesh(eg, M.paint);
    em.castShadow = true;
    elev.add(em);
    root.add(elev);
    (parts.elevators ??= []).push(elev);
  }
  ex.add(
    extrudeZY(
      [
        [4.55, 0.27],
        [5.28, 1.4],
        [5.5, 1.4],
        [5.5, 0.27],
      ],
      -0.03,
      0.03,
    ),
    M.paint,
    null,
    castOpts,
  );
  {
    const rud = new THREE.Group();
    rud.position.set(0, 0, 5.5);
    const rg = extrudeZY(
      [
        [0, 0.27],
        [0, 1.4],
        [0.27, 1.36],
        [0.3, 0.27],
      ],
      -0.02,
      0.02,
    );
    const rm = new THREE.Mesh(rg, M.paint);
    rm.castShadow = true;
    rud.add(rm);
    root.add(rud);
    parts.rudder = rud;
  }
  ex.build(root);
  return { root, parts };
}
