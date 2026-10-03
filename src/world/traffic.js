// Low-poly A320/737-class airliner model and scripted arrival traffic onto runway 22.
// Aircraft body frame is the Three.js one: -Z nose, +Y up, +X right wing, origin near the CG.
import * as THREE from 'three';
import { runwayEnd, makeCanvasTexture, glowTexture, distanceScaledSprite } from './airport.js';
import { mergeStaticMeshes } from './mergeStatic.js';

const DEG = Math.PI / 180;
const KT = 0.514444;

// ---------------------------------------------------------------------------
// Liveries
// ---------------------------------------------------------------------------

export const LIVERIES = {
  DAL: { name: 'DELTA', body: '#f2f3f5', belly: '#14284b', tail: '#c8102e', stripe: '#c8102e', text: '#14284b', engine: '#e8e9ec', pattern: 'dal' },
  AAL: { name: 'American', body: '#b9bdc3', belly: '#a2a7ae', tail: '#c9ccd0', stripe: null, text: '#1d3f77', engine: '#8f949a', pattern: 'aal', shiny: true },
  JBU: { name: 'jetBlue', body: '#f5f7fa', belly: '#d8e1ef', tail: '#0b3d91', stripe: '#1c63c9', text: '#0b3d91', engine: '#e8edf5', pattern: 'jbu' },
  UAL: { name: 'UNITED', body: '#f3f4f6', belly: '#6d84a3', tail: '#0b2a5b', stripe: null, text: '#0b2a5b', engine: '#e6e8ec', pattern: 'ual' },
  RPA: { name: 'Republic', body: '#f4f5f7', belly: '#dfe2e8', tail: '#12284c', stripe: '#12284c', text: '#12284c', engine: '#e6e8ec', pattern: 'rpa' },
  SWA: { name: 'Southwest', body: '#2447a0', belly: '#2447a0', tail: '#2447a0', stripe: '#e8a317', stripe2: '#d2272f', text: '#ffffff', engine: '#2447a0', pattern: 'swa' },
  EDV: { name: 'Endeavor', body: '#f4f5f7', belly: '#dde1e7', tail: '#12284c', stripe: '#12284c', text: '#12284c', engine: '#e6e8ec', pattern: 'edv' },
  ACA: { name: 'AIR CANADA', body: '#f6f6f6', belly: '#dedede', tail: '#0c0d0f', stripe: '#d52b1e', text: '#0c0d0f', engine: '#dcdcdc', pattern: 'aca' },
};
export const LIVERY_CODES = Object.keys(LIVERIES);

/** Callsigns used by the arrival traffic; the ATC module uses the same ids. */
export const CALLSIGNS = ['DAL1287', 'AAL342', 'JBU619', 'UAL520', 'RPA4512', 'SWA2207', 'EDV5096', 'ACA717'];

// ---------------------------------------------------------------------------
// Airliner geometry (built once, shared by every instance)
// ---------------------------------------------------------------------------

const FUSE_R = 1.98;
const FUSE_HALF = 19;
const GROUND_Y = -3.95; // bottom of the wheels relative to the body origin
const GROUND_Y_CLEAR = -GROUND_Y;

function fuseR(z) {
  if (z <= -12) {
    const u = (-12 - z) / 7;
    return FUSE_R * Math.pow(Math.max(0, 1 - Math.pow(u, 2.2)), 1 / 2.2);
  }
  if (z <= 8) return FUSE_R;
  const w = (z - 8) / 11;
  return FUSE_R * (1 - 0.88 * Math.pow(w, 1.5));
}
const centreY = (z) => (z < -12 ? -0.55 * Math.pow((-12 - z) / 7, 2) : z > 8 ? 1.3 * Math.pow((z - 8) / 11, 2) : 0);

function finishLathe(geo) {
  geo.rotateX(-Math.PI / 2); // lathe axis (Y) becomes -Z: y_old = -z
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) pos.setY(i, pos.getY(i) + centreY(pos.getZ(i)));
  return geo;
}

function makeFuselage() {
  const zs = [];
  for (let i = 0; i <= 10; i++) zs.push(FUSE_HALF - i * 1.1);
  zs.push(-4, -12);
  const pts = [new THREE.Vector2(0, -FUSE_HALF)];
  for (const z of zs) pts.push(new THREE.Vector2(fuseR(z), -z));
  for (let j = 1; j <= 24; j++) {
    const s = 1 - j / 24;
    const z = -12 - 7 * (1 - s * s);
    pts.push(new THREE.Vector2(fuseR(z), -z));
  }
  const geo = new THREE.LatheGeometry(pts, 40);
  const uv = geo.attributes.uv;
  const pos = geo.attributes.position;
  for (let i = 0; i < uv.count; i++) uv.setY(i, (pos.getY(i) + FUSE_HALF) / (2 * FUSE_HALF));
  return finishLathe(geo);
}

function lathePatch(zA, zB, phi0, phi1, dr) {
  const pts = [];
  for (let i = 0; i <= 6; i++) {
    const z = zB - ((zB - zA) * i) / 6;
    pts.push(new THREE.Vector2(fuseR(z) + dr, -z));
  }
  return finishLathe(new THREE.LatheGeometry(pts, 6, phi0 * DEG, (phi1 - phi0) * DEG));
}

function airfoilRing(n = 9, thickness = 1) {
  const upper = [];
  for (let i = 0; i <= n; i++) {
    const x = (1 - Math.cos((Math.PI * i) / n)) / 2;
    const yt = 5 * 0.12 * thickness * (0.2969 * Math.sqrt(x) - 0.126 * x - 0.3516 * x * x + 0.2843 * x ** 3 - 0.1036 * x ** 4);
    upper.push([x, yt]);
  }
  const ring = upper.map(([x, y]) => [x, y]);
  for (let i = n - 1; i >= 1; i--) ring.push([upper[i][0], -upper[i][1]]);
  return ring;
}

/** Lofted wing. Span runs along +X (mirrored for side = -1), chord along +Z (aft), thickness along Y. */
function makeWing({ x0, y0, z0, span, chords, tcs, stations, sweepDeg, dihedralDeg, side = 1 }) {
  const ring = airfoilRing();
  const N = ring.length;
  const verts = [];
  stations.forEach((f, si) => {
    const x = x0 + span * f;
    const chord = chords[si];
    const zLE = z0 + (x - x0) * Math.tan(sweepDeg * DEG);
    const y = y0 + (x - x0) * Math.tan(dihedralDeg * DEG);
    for (const [cx, cy] of ring) verts.push(side * x, y + (cy * chord * tcs[si]) / 0.12, zLE + cx * chord);
  });
  const idx = [];
  for (let s = 0; s < stations.length - 1; s++) {
    for (let j = 0; j < N; j++) {
      const a = s * N + j;
      const b = s * N + ((j + 1) % N);
      const c = (s + 1) * N + ((j + 1) % N);
      const d = (s + 1) * N + j;
      idx.push(a, b, c, a, c, d);
    }
  }
  // Tip cap.
  const last = (stations.length - 1) * N;
  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (let j = 0; j < N; j++) {
    cx += verts[(last + j) * 3];
    cy += verts[(last + j) * 3 + 1];
    cz += verts[(last + j) * 3 + 2];
  }
  verts.push(cx / N, cy / N, cz / N);
  const centre = verts.length / 3 - 1;
  for (let j = 0; j < N; j++) idx.push(last + j, last + ((j + 1) % N), centre);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** Flat tail surface from an outline of [aft distance, height] points, in the YZ plane. */
function makeFin(points, thick) {
  const shape = new THREE.Shape(points.map(([a, u]) => new THREE.Vector2(a, u)));
  const g = new THREE.ExtrudeGeometry(shape, { depth: thick, bevelEnabled: false });
  g.translate(0, 0, -thick / 2);
  const maxA = Math.max(...points.map((p) => p[0]));
  const maxU = Math.max(...points.map((p) => p[1]));
  const uv = g.attributes.uv;
  const pos = g.attributes.position;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, pos.getX(i) / maxA, pos.getY(i) / maxU);
  g.rotateY(-Math.PI / 2);
  return g;
}

function makeNacelle() {
  const prof = [
    [0.0, 2.35],
    [0.4, 2.35],
    [0.52, 2.1],
    [0.8, 1.2],
    [1.03, 0.1],
    [1.13, -1.0],
    [1.15, -1.7],
    [1.08, -2.15],
    [0.95, -2.22],
  ];
  const g = new THREE.LatheGeometry(
    prof.map(([r, z]) => new THREE.Vector2(r, -z)),
    28,
  );
  g.rotateX(-Math.PI / 2);
  return g;
}

let partsCache = null;
function getParts() {
  if (partsCache) return partsCache;
  const P = {};
  P.fuselage = makeFuselage();
  P.windscreen = [
    lathePatch(-15.7, -14.55, 7, 50, 0.025),
    lathePatch(-15.7, -14.55, -50, -7, 0.025),
    lathePatch(-14.35, -13.55, 54, 76, 0.025),
    lathePatch(-14.35, -13.55, -76, -54, 0.025),
  ];
  const wingParams = { x0: 1.0, y0: -1.1, z0: -1.8, span: 16, chords: [6.2, 3.7, 1.45], tcs: [0.14, 0.11, 0.09], stations: [0, 0.34, 1], sweepDeg: 25.5, dihedralDeg: 5.5 };
  P.wingR = makeWing({ ...wingParams, side: 1 });
  P.wingL = makeWing({ ...wingParams, side: -1 });
  const stabParams = { x0: 0.4, y0: 0.55, z0: 11.4, span: 6.0, chords: [3.9, 1.5], tcs: [0.1, 0.09], stations: [0, 1], sweepDeg: 31, dihedralDeg: 6 };
  P.stabR = makeWing({ ...stabParams, side: 1 });
  P.stabL = makeWing({ ...stabParams, side: -1 });
  P.fin = makeFin(
    [
      [0, 0],
      [7.5, 0],
      [8.3, 7.4],
      [5.6, 7.4],
    ],
    0.3,
  );
  P.winglet = makeFin(
    [
      [0, 0],
      [1.45, 0],
      [1.9, 1.75],
      [0.95, 1.75],
    ],
    0.1,
  );
  P.nacelle = makeNacelle();
  P.intake = new THREE.CircleGeometry(0.93, 20);
  P.duct = new THREE.CylinderGeometry(0.94, 0.94, 0.7, 20, 1, true);
  P.spinner = new THREE.ConeGeometry(0.28, 0.55, 14);
  P.spinner.rotateX(-Math.PI / 2);
  P.exhaust = new THREE.ConeGeometry(0.34, 0.9, 14);
  P.exhaust.rotateX(Math.PI / 2);
  P.pylon = new THREE.BoxGeometry(0.34, 0.95, 3.3);
  P.fairing = new THREE.SphereGeometry(1, 20, 12);
  P.wheelMain = new THREE.CylinderGeometry(0.55, 0.55, 0.4, 18);
  P.wheelMain.rotateZ(Math.PI / 2);
  P.wheelNose = new THREE.CylinderGeometry(0.4, 0.4, 0.3, 16);
  P.wheelNose.rotateZ(Math.PI / 2);
  P.hub = new THREE.CylinderGeometry(0.28, 0.28, 0.44, 12);
  P.hub.rotateZ(Math.PI / 2);
  P.strutMain = new THREE.CylinderGeometry(0.11, 0.15, 2.15, 10);
  P.strutNose = new THREE.CylinderGeometry(0.09, 0.12, 1.65, 10);
  P.bogie = new THREE.BoxGeometry(1.15, 0.12, 0.2);
  P.noseDoor = new THREE.BoxGeometry(1.1, 0.04, 1.8);
  P.sphere = new THREE.SphereGeometry(0.09, 8, 6);
  // The parts outlive any one airliner, so merging must never dispose them.
  for (const geo of Object.values(P).flat()) geo.userData.shared = true;
  partsCache = P;
  return P;
}

// ---------------------------------------------------------------------------
// Livery materials and textures
// ---------------------------------------------------------------------------

const PXM = 41.2; // fuselage texture pixels per metre
const FUSE_TEX_W = 512;
const FUSE_TEX_H = Math.round(2 * FUSE_HALF * PXM);

function drawFuselage(ctx, L) {
  const W = FUSE_TEX_W;
  const H = FUSE_TEX_H;
  const xPhi = (d) => (d / 360) * W;
  const yZ = (z) => (z + FUSE_HALF) * PXM;
  ctx.fillStyle = L.body;
  ctx.fillRect(0, 0, W, H);
  if (L.belly !== L.body) {
    ctx.fillStyle = L.belly;
    ctx.fillRect(xPhi(118), 0, xPhi(242) - xPhi(118), H);
  }
  if (L.stripe) {
    ctx.fillStyle = L.stripe;
    ctx.fillRect(xPhi(112), yZ(-13.5), xPhi(118) - xPhi(112), H);
    ctx.fillRect(xPhi(242), yZ(-13.5), xPhi(248) - xPhi(242), H);
    if (L.stripe2) {
      ctx.fillStyle = L.stripe2;
      ctx.fillRect(xPhi(106), yZ(-13.5), xPhi(112) - xPhi(106), H);
      ctx.fillRect(xPhi(248), yZ(-13.5), xPhi(254) - xPhi(248), H);
    }
  }
  // Windows and doors on both sides.
  ctx.fillStyle = '#1b222d';
  const wph = 0.27 * PXM;
  const wpw = 0.38 * PXM;
  for (let z = -11.9; z < 13.3; z += 0.533) {
    if ((z > 7.6 && z < 8.8) || (z > -14.4 && z < -13.1)) continue;
    for (const phi of [74, 286]) {
      const x = xPhi(phi);
      const y = yZ(z);
      ctx.beginPath();
      ctx.roundRect(x - wpw / 2, y - wph / 2, wpw, wph, 3);
      ctx.fill();
    }
  }
  ctx.strokeStyle = 'rgba(40,44,50,0.55)';
  ctx.lineWidth = 1.4;
  for (const phi of [78, 282]) {
    for (const [za, zb] of [
      [-14.3, -13.2],
      [7.5, 8.7],
      [-2.2, -1.5],
      [1.4, 2.1],
    ]) {
      ctx.strokeRect(xPhi(phi) - 1.0 * PXM * 0.5, yZ(za), 1.0 * PXM, (zb - za) * PXM);
    }
  }
  // Airline name on both sides.
  ctx.fillStyle = L.text;
  ctx.font = `bold ${Math.round(1.6 * PXM)}px "Helvetica Neue", Arial, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.save();
  ctx.translate(xPhi(46), yZ(-2.5));
  ctx.rotate(-Math.PI / 2);
  ctx.fillText(L.name, 0, 0);
  ctx.restore();
  ctx.save();
  ctx.translate(xPhi(314), yZ(-2.5));
  ctx.rotate(Math.PI / 2);
  ctx.fillText(L.name, 0, 0);
  ctx.restore();
  // Light dirt streaks along the belly line and behind the engines.
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, 'rgba(0,0,0,0)');
  g.addColorStop(1, 'rgba(40,36,30,0.12)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
}

function drawTail(ctx, L, w, h) {
  ctx.fillStyle = L.tail;
  ctx.fillRect(0, 0, w, h);
  switch (L.pattern) {
    case 'dal':
      ctx.fillStyle = '#14284b';
      ctx.beginPath();
      ctx.moveTo(0, h * 0.62);
      ctx.lineTo(w, h * 0.18);
      ctx.lineTo(w, h);
      ctx.lineTo(0, h);
      ctx.fill();
      ctx.fillStyle = '#e8e8ec';
      ctx.beginPath();
      ctx.moveTo(0, h * 0.62);
      ctx.lineTo(w, h * 0.18);
      ctx.lineTo(w, h * 0.23);
      ctx.lineTo(0, h * 0.68);
      ctx.fill();
      break;
    case 'aal': {
      ctx.fillStyle = '#c9ccd0';
      ctx.fillRect(0, 0, w, h);
      ctx.save();
      ctx.translate(w * 0.5, h * 0.62);
      ctx.rotate(-0.85);
      const bands = ['#c8102e', '#f4f4f4', '#1d3f77'];
      bands.forEach((c, i) => {
        ctx.fillStyle = c;
        ctx.fillRect(-w, -h * 0.26 + i * h * 0.17, w * 2, h * 0.17);
      });
      ctx.restore();
      break;
    }
    case 'jbu':
      for (let r = 0; r < 9; r++) {
        for (let c = 0; c < 10; c++) {
          const size = (w / 10) * (0.25 + 0.7 * (r / 8));
          ctx.fillStyle = (r + c) % 2 ? '#2a6fd6' : '#4a8fe8';
          ctx.fillRect(c * (w / 10) + 2, h - (r + 1) * (h / 9) + 2, size, size);
        }
      }
      break;
    case 'ual': {
      ctx.save();
      ctx.beginPath();
      ctx.arc(w * 0.5, h * 0.58, h * 0.3, 0, Math.PI * 2);
      ctx.clip();
      ctx.fillStyle = '#2f78d0';
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = 'rgba(255,255,255,0.8)';
      ctx.lineWidth = 3;
      for (let i = -3; i <= 3; i++) {
        ctx.beginPath();
        ctx.ellipse(w * 0.5, h * 0.58, h * 0.3 * Math.abs(i / 3) + 1, h * 0.3, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(0, h * 0.58 + i * h * 0.09);
        ctx.lineTo(w, h * 0.58 + i * h * 0.09);
        ctx.stroke();
      }
      ctx.restore();
      break;
    }
    case 'rpa':
    case 'edv':
      ctx.strokeStyle = '#e8ecf4';
      ctx.lineWidth = h * 0.05;
      ctx.beginPath();
      ctx.moveTo(0, h * 0.9);
      ctx.quadraticCurveTo(w * 0.5, h * 0.7, w, h * 0.2);
      ctx.stroke();
      ctx.strokeStyle = L.pattern === 'rpa' ? '#c8102e' : '#5b8bd6';
      ctx.lineWidth = h * 0.025;
      ctx.beginPath();
      ctx.moveTo(0, h * 0.97);
      ctx.quadraticCurveTo(w * 0.5, h * 0.78, w, h * 0.3);
      ctx.stroke();
      break;
    case 'swa':
      ctx.fillStyle = '#d2272f';
      ctx.beginPath();
      ctx.moveTo(0, h * 0.7);
      ctx.lineTo(w, h * 0.25);
      ctx.lineTo(w, h * 0.5);
      ctx.lineTo(0, h * 0.95);
      ctx.fill();
      ctx.fillStyle = '#e8a317';
      ctx.beginPath();
      ctx.moveTo(0, h * 0.82);
      ctx.lineTo(w, h * 0.38);
      ctx.lineTo(w, h * 0.5);
      ctx.lineTo(0, h * 0.95);
      ctx.fill();
      break;
    case 'aca': {
      ctx.fillStyle = '#d52b1e';
      ctx.beginPath();
      ctx.arc(w * 0.5, h * 0.5, h * 0.28, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * Math.PI * 2;
        const r = (i % 2 ? 0.1 : 0.2) * h;
        ctx.lineTo(w * 0.5 + Math.sin(a) * r, h * 0.5 - Math.cos(a) * r);
      }
      ctx.fill();
      break;
    }
    default:
  }
}

const matCache = new Map();
function liveryMaterials(code) {
  if (matCache.has(code)) return matCache.get(code);
  const L = LIVERIES[code] ?? LIVERIES.DAL;
  const fuseTex = makeCanvasTexture(FUSE_TEX_W, FUSE_TEX_H, (ctx) => drawFuselage(ctx, L), { repeat: false, anisotropy: 8 });
  const tailTex = makeCanvasTexture(512, 448, (ctx, w, h) => drawTail(ctx, L, w, h), { repeat: false });
  const m = {
    fuselage: new THREE.MeshStandardMaterial({ color: fuseTex ? 0xffffff : L.body, map: fuseTex, roughness: L.shiny ? 0.28 : 0.42, metalness: L.shiny ? 0.5 : 0.12 }),
    tail: new THREE.MeshStandardMaterial({ color: tailTex ? 0xffffff : L.tail, map: tailTex, roughness: 0.42, metalness: 0.12, side: THREE.DoubleSide }),
    winglet: new THREE.MeshStandardMaterial({ color: L.tail === '#c9ccd0' ? '#c8102e' : L.tail, roughness: 0.4, metalness: 0.1, side: THREE.DoubleSide }),
    engine: new THREE.MeshStandardMaterial({ color: L.engine, roughness: 0.4, metalness: 0.2, side: THREE.DoubleSide }),
    belly: new THREE.MeshStandardMaterial({ color: L.belly, roughness: 0.5, metalness: 0.1 }),
  };
  matCache.set(code, m);
  return m;
}

let sharedMats = null;
function getSharedMats() {
  if (!sharedMats) {
    sharedMats = {
      wing: new THREE.MeshStandardMaterial({ color: 0xcfd3d8, roughness: 0.42, metalness: 0.3, side: THREE.DoubleSide }),
      glass: new THREE.MeshStandardMaterial({ color: 0x0d151d, roughness: 0.08, metalness: 0.7 }),
      dark: new THREE.MeshStandardMaterial({ color: 0x2a2c2f, roughness: 0.85 }),
      metal: new THREE.MeshStandardMaterial({ color: 0xb5b9bd, roughness: 0.35, metalness: 0.8 }),
      tyre: new THREE.MeshStandardMaterial({ color: 0x151515, roughness: 0.95 }),
      duct: new THREE.MeshStandardMaterial({ color: 0x3a3c40, roughness: 0.6, metalness: 0.3, side: THREE.BackSide }),
      // Navigation bulbs: one material, the colour comes from per-vertex colours.
      bulb: new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false }),
    };
  }
  return sharedMats;
}

// ---------------------------------------------------------------------------
// Airliner
// ---------------------------------------------------------------------------

const spriteMats = new Map();
function glowSprite(color, size, perMetre, opacity = 1) {
  const key = `${color}-${opacity}`;
  if (!spriteMats.has(key)) {
    spriteMats.set(
      key,
      new THREE.SpriteMaterial({
        map: glowTexture(),
        color,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        transparent: true,
        opacity,
        fog: false,
        toneMapped: false,
      }),
    );
  }
  return distanceScaledSprite(new THREE.Sprite(spriteMats.get(key)), size, perMetre);
}

// Wing tip (x = 17): height and z of its leading edge.
const TIP_Y = -1.1 + 16 * Math.tan(5.5 * DEG);
const TIP_Z = -1.8 + 16 * Math.tan(25.5 * DEG);
const WING_TIP_Y = TIP_Y + 0.45;

// Navigation, strobe and beacon lights: bulb colour, glow sprite colour, position, glow size and growth per metre.
const NAV_LIGHTS = {
  steady: [
    { bulb: 0xff2020, glow: 0xff2020, p: [-17.1, WING_TIP_Y, TIP_Z + 1.2], size: 0.9, k: 0.0016 },
    { bulb: 0x20ff50, glow: 0x20ff50, p: [17.1, WING_TIP_Y, TIP_Z + 1.2], size: 0.9, k: 0.0016 },
    { bulb: 0xffffff, glow: 0xffffff, p: [0, 1.45, 19.1], size: 0.7, k: 0.0012 },
  ],
  strobes: [
    { bulb: 0xffffff, glow: 0xffffff, p: [-17.25, WING_TIP_Y + 0.2, TIP_Z + 1.6], size: 1.2, k: 0.004 },
    { bulb: 0xffffff, glow: 0xffffff, p: [17.25, WING_TIP_Y + 0.2, TIP_Z + 1.6], size: 1.2, k: 0.004 },
    { bulb: 0xffffff, glow: 0xffffff, p: [0, 1.55, 19.2], size: 1.0, k: 0.003 },
  ],
  beacon: [
    { bulb: 0xff2020, glow: 0xff3030, p: [0, FUSE_R + 0.1, -1], size: 0.8, k: 0.002 },
    { bulb: 0xff2020, glow: 0xff3030, p: [0, -FUSE_R - 0.1, 1], size: 0.8, k: 0.002 },
  ],
};

/**
 * Builds the static geometry of one livery once: the body merged to one mesh per material, plus
 * 'gear' and 'lights' sub-groups merged the same way. createAirliner clones it (geometry and
 * materials are shared) and adds the per-instance light sprites.
 */
function buildAirlinerTemplate(code) {
  const P = getParts();
  const S = getSharedMats();
  const M = liveryMaterials(code);
  const g = new THREE.Group();
  g.name = `airliner-${code}`;

  g.add(new THREE.Mesh(P.fuselage, M.fuselage));
  for (const w of P.windscreen) g.add(new THREE.Mesh(w, S.glass));

  g.add(new THREE.Mesh(P.wingR, S.wing), new THREE.Mesh(P.wingL, S.wing));
  g.add(new THREE.Mesh(P.stabR, S.wing), new THREE.Mesh(P.stabL, S.wing));
  const fin = new THREE.Mesh(P.fin, M.tail);
  fin.position.set(0, 0.35, 8.9);
  g.add(fin);

  const fairing = new THREE.Mesh(P.fairing, M.belly);
  fairing.scale.set(2.1, 0.62, 5.2);
  fairing.position.set(0, -1.62, 0.6);
  g.add(fairing);

  // Winglets.
  for (const side of [1, -1]) {
    const wl = new THREE.Mesh(P.winglet, M.winglet);
    wl.position.set(side * 17.0, TIP_Y, TIP_Z);
    wl.rotation.z = -side * 0.22;
    g.add(wl);
  }

  // Engines.
  for (const side of [1, -1]) {
    const eng = new THREE.Group();
    eng.position.set(side * 5.75, -1.95, -3.5);
    eng.add(new THREE.Mesh(P.nacelle, M.engine));
    const duct = new THREE.Mesh(P.duct, S.duct);
    duct.position.z = -1.88;
    eng.add(duct);
    const face = new THREE.Mesh(P.intake, S.dark);
    face.position.z = -1.55;
    face.rotation.y = Math.PI;
    eng.add(face);
    const spin = new THREE.Mesh(P.spinner, S.metal);
    spin.position.z = -1.78;
    eng.add(spin);
    const exh = new THREE.Mesh(P.exhaust, S.metal);
    exh.position.z = 2.6;
    eng.add(exh);
    const pylon = new THREE.Mesh(P.pylon, S.wing);
    pylon.position.set(0, 1.18, 0.5);
    eng.add(pylon);
    g.add(eng);
  }

  // Landing gear.
  const gear = new THREE.Group();
  gear.name = 'gear';
  const nose = new THREE.Group();
  nose.position.set(0, 0, -14.3);
  const ns = new THREE.Mesh(P.strutNose, S.metal);
  ns.position.y = -2.75;
  nose.add(ns);
  for (const dx of [-0.26, 0.26]) {
    const w = new THREE.Mesh(P.wheelNose, S.tyre);
    w.position.set(dx, -3.55, 0);
    const hub = new THREE.Mesh(P.hub, S.metal);
    hub.scale.set(0.7, 0.65, 0.65);
    hub.position.copy(w.position);
    nose.add(w, hub);
  }
  gear.add(nose);
  for (const side of [1, -1]) {
    const main = new THREE.Group();
    main.position.set(side * 3.6, 0, 1.0);
    const st = new THREE.Mesh(P.strutMain, S.metal);
    st.position.y = -2.35;
    main.add(st);
    const bg = new THREE.Mesh(P.bogie, S.dark);
    bg.position.y = -3.4;
    bg.rotation.y = Math.PI / 2;
    main.add(bg);
    for (const dx of [-0.38, 0.38]) {
      const w = new THREE.Mesh(P.wheelMain, S.tyre);
      w.position.set(dx, -3.4, 0);
      const hub = new THREE.Mesh(P.hub, S.metal);
      hub.position.copy(w.position);
      main.add(w, hub);
    }
    gear.add(main);
  }
  g.add(gear);

  // Light bulbs (the glow sprites are added per instance).
  const lights = new THREE.Group();
  lights.name = 'lights';
  const bulbGeos = new Map();
  for (const l of [...NAV_LIGHTS.steady, ...NAV_LIGHTS.strobes, ...NAV_LIGHTS.beacon]) {
    if (!bulbGeos.has(l.bulb)) {
      const geo = P.sphere.clone();
      const c = new THREE.Color(l.bulb);
      const n = geo.attributes.position.count;
      geo.setAttribute('color', new THREE.Float32BufferAttribute(Array.from({ length: n }, () => [c.r, c.g, c.b]).flat(), 3));
      bulbGeos.set(l.bulb, geo);
    }
    const bulb = new THREE.Mesh(bulbGeos.get(l.bulb), S.bulb);
    bulb.position.set(...l.p);
    lights.add(bulb);
  }
  g.add(lights);

  mergeStaticMeshes(g, { cellSize: Infinity, keep: (o) => o === gear || o === lights, name: 'body' });
  mergeStaticMeshes(gear, { cellSize: Infinity, name: 'gear' });
  mergeStaticMeshes(lights, { cellSize: Infinity, name: 'bulbs' });
  // The merged geometry is cached and shared by every instance of this livery.
  g.traverse((o) => {
    if (o.geometry) o.geometry.userData.shared = true;
  });
  return g;
}

const airlinerTemplates = new Map();

/**
 * About 38 m long, 35 m span. `livery` is a callsign prefix (DAL, AAL, JBU, UAL, RPA, SWA, EDV, ACA).
 * `userData` carries: setGear(down), setLights(on), animate(timeSec), groundOffset (CG height above the wheels).
 * The static geometry is merged: about 10 body meshes, 3 gear meshes and 1 bulb mesh.
 */
export function createAirliner({ livery = 'DAL' } = {}) {
  const code = typeof livery === 'string' && LIVERIES[livery] ? livery : 'DAL';
  if (!airlinerTemplates.has(code)) airlinerTemplates.set(code, buildAirlinerTemplate(code));
  const g = airlinerTemplates.get(code).clone(true);
  const gear = g.getObjectByName('gear');
  const lights = g.getObjectByName('lights');

  const addGlow = (l) => {
    const glow = glowSprite(l.glow, l.size, l.k);
    glow.position.set(...l.p);
    lights.add(glow);
    return glow;
  };
  NAV_LIGHTS.steady.forEach(addGlow);
  const strobes = NAV_LIGHTS.strobes.map(addGlow);
  const beacon = NAV_LIGHTS.beacon.map(addGlow);
  const landing = [
    glowSprite(0xfff4d8, 2.2, 0.0065),
    glowSprite(0xfff4d8, 2.2, 0.0065),
    glowSprite(0xfff0d0, 1.6, 0.004, 0.8),
  ];
  landing[0].position.set(-3.4, -1.35, -2.2);
  landing[1].position.set(3.4, -1.35, -2.2);
  landing[2].position.set(0, -2.7, -14.0);
  const landingGroup = new THREE.Group();
  landingGroup.add(...landing);
  g.add(landingGroup);
  landingGroup.visible = false;

  const phase = Math.random() * 10;
  g.userData = {
    livery: code,
    groundOffset: -GROUND_Y,
    setGear(down) {
      gear.visible = !!down;
    },
    setLights(on) {
      landingGroup.visible = !!on;
    },
    animate(t) {
      const tt = t + phase;
      const flash = tt % 1.2 < 0.07 || (tt % 1.2 > 0.2 && tt % 1.2 < 0.27);
      for (const s of strobes) s.visible = flash;
      const b = tt % 1.7 < 0.18;
      for (const s of beacon) s.visible = b;
    },
  };
  g.userData.animate(0);
  return g;
}

// ---------------------------------------------------------------------------
// Arrival traffic
// ---------------------------------------------------------------------------

const TAN3 = Math.tan(3 * DEG);
const TCH = 12; // glide path height over the threshold (m)
const FLARE_Y = 7.2;
const VS_TOUCH = -0.35; // sink rate at touchdown (m/s)
const V_FAR = 150 * KT;
const V_FINAL = 135 * KT;
const V_TURNOFF = 20 * KT;
const GROUND = 0.04;
const START_S = 16000;

const smooth = (x) => {
  const t = Math.min(1, Math.max(0, x));
  return t * t * (3 - 2 * t);
};

/**
 * Scripted arrivals onto runway 22. `onEvent({ type, callsign, runway })` reports
 * 'checkin' (14 km), 'short-final' (3 km), 'touchdown' and 'clear-of-runway'.
 */
export function createTraffic(airport, options = {}) {
  const onEvent = options.onEvent ?? (() => {});
  const random = options.random ?? Math.random;
  const rw = airport.runways.find((r) => r.ref.split('/').some((d) => parseInt(d, 10) === 22)) ?? airport.runways[0];
  const thr = runwayEnd(rw, '22');
  const h = thr.headingTrueDeg * DEG;
  const dir = { x: Math.sin(h), z: -Math.cos(h) };
  const right = { x: Math.cos(h), z: Math.sin(h) };
  const clearLateral = rw.width / 2 + 22;

  const object = new THREE.Group();
  object.name = 'traffic';
  const active = [];
  let time = 0;
  let spawnTimer = 0;

  const fire = (type, ac) => onEvent({ type, callsign: ac.callsign, runway: '22' });
  const approachSpeed = (s) => V_FINAL + (V_FAR - V_FINAL) * smooth((s - 8000) / 8000);

  function pickCallsign() {
    const used = new Set(active.map((a) => a.callsign));
    const free = CALLSIGNS.filter((c) => !used.has(c));
    return free.length ? free[Math.floor(random() * free.length) % free.length] : null;
  }

  function place(ac) {
    const m = ac.mesh;
    let x;
    let z;
    if (ac.world) {
      x = ac.x;
      z = ac.z;
    } else {
      x = thr.x - dir.x * ac.s;
      z = thr.z - dir.z * ac.s;
    }
    const heading = ac.world ? ac.hdg : h;
    const wobble = Math.sin(time * 0.8 + ac.seed) * 0.0035;
    const pitch = ac.pitch + wobble;
    const clear = GROUND_Y_CLEAR * Math.cos(pitch) + 1.0 * Math.sin(pitch);
    m.position.set(x, GROUND + ac.y + clear, z);
    m.rotation.set(pitch, -heading, Math.sin(time * 0.5 + ac.seed) * 0.006, 'YXZ');
  }

  function spawn(s) {
    const callsign = pickCallsign();
    if (!callsign) return false;
    const mesh = createAirliner({ livery: callsign.slice(0, 3) });
    mesh.userData.setGear(true);
    mesh.userData.setLights(true);
    const v = approachSpeed(s);
    const ac = {
      callsign,
      mesh,
      phase: 'final',
      s,
      y: TCH + TAN3 * s,
      v,
      pitch: 3.2 * DEG,
      world: false,
      seed: random() * 10,
      sent: { checkin: s < 14000, shortFinal: s < 3000, clear: false },
      t: 0,
    };
    active.push(ac);
    object.add(mesh);
    place(ac);
    return true;
  }

  function touchdown(ac) {
    ac.world = true;
    ac.x = thr.x - dir.x * ac.s;
    ac.z = thr.z - dir.z * ac.s;
    ac.hdg = h;
    ac.y = 0;
    ac.phase = 'rollout';
    ac.t = 0;
    ac.touchPitch = ac.pitch;
    fire('touchdown', ac);
  }

  function step(ac, dt) {
    switch (ac.phase) {
      case 'final': {
        ac.v += Math.max(-0.6 * dt, Math.min(0.6 * dt, approachSpeed(ac.s) - ac.v));
        ac.s -= ac.v * dt;
        ac.y = TCH + TAN3 * ac.s;
        ac.pitch += (3.2 * DEG - ac.pitch) * Math.min(1, dt);
        if (!ac.sent.checkin && ac.s <= 14000) {
          ac.sent.checkin = true;
          fire('checkin', ac);
        }
        if (!ac.sent.shortFinal && ac.s <= 3000) {
          ac.sent.shortFinal = true;
          fire('short-final', ac);
        }
        if (ac.y <= FLARE_Y) {
          ac.phase = 'flare';
          ac.t = 0;
          ac.y0 = ac.y;
          ac.vs0 = -ac.v * TAN3;
          ac.T = (-2 * ac.y0) / (ac.vs0 + VS_TOUCH);
          ac.pitch0 = ac.pitch;
        }
        break;
      }
      case 'flare': {
        ac.t += dt;
        const f = Math.min(1, ac.t / ac.T);
        ac.y = Math.max(0, ac.y0 + ac.vs0 * ac.t + ((VS_TOUCH - ac.vs0) / (2 * ac.T)) * ac.t * ac.t);
        ac.v -= 1.2 * dt;
        ac.s -= ac.v * dt;
        ac.pitch = ac.pitch0 + (5.8 * DEG - ac.pitch0) * smooth(f);
        if (ac.t >= ac.T) touchdown(ac);
        break;
      }
      case 'rollout': {
        ac.t += dt;
        ac.v = Math.max(V_TURNOFF, ac.v - (ac.t < 3 ? 1.0 : 2.4) * dt);
        ac.pitch = ac.touchPitch * (1 - smooth(ac.t / 3.5));
        advance(ac, dt);
        if (ac.v <= V_TURNOFF + 0.01 && ac.t > 4) {
          ac.phase = 'turnoff';
          ac.t = 0;
          ac.turned = 0;
        }
        break;
      }
      case 'turnoff': {
        ac.t += dt;
        const rate = Math.min(7 * DEG * dt, 55 * DEG - ac.turned);
        ac.turned += rate;
        ac.hdg += rate;
        ac.v += (8.5 - ac.v) * Math.min(1, 0.2 * dt);
        advance(ac, dt);
        const lateral = (ac.x - thr.x) * right.x + (ac.z - thr.z) * right.z;
        if (!ac.sent.clear && lateral > clearLateral) {
          ac.sent.clear = true;
          fire('clear-of-runway', ac);
        }
        if (lateral > 110 || ac.t > 45) ac.phase = 'done';
        break;
      }
      default:
    }
  }

  function advance(ac, dt) {
    ac.x += Math.sin(ac.hdg) * ac.v * dt;
    ac.z -= Math.cos(ac.hdg) * ac.v * dt;
  }

  // At startup one aircraft is on a 3.8 km final (lands within the first minute) and the next about 15 km out.
  spawn(3800);
  spawn(15000);
  spawnTimer = 95 + random() * 35;

  function update(dt) {
    if (!(dt > 0)) return;
    dt = Math.min(dt, 0.25);
    time += dt;
    spawnTimer -= dt;
    if (spawnTimer <= 0) {
      if (spawn(START_S)) spawnTimer = 95 + random() * 35;
      else spawnTimer = 5;
    }
    for (let i = active.length - 1; i >= 0; i--) {
      const ac = active[i];
      step(ac, dt);
      if (ac.phase === 'done') {
        object.remove(ac.mesh);
        active.splice(i, 1);
        continue;
      }
      place(ac);
      ac.mesh.userData.animate(time);
    }
  }

  return {
    object,
    update,
    /** Snapshot of the aircraft currently in the circuit (read-only). */
    aircraft: () => active.map((a) => ({ callsign: a.callsign, phase: a.phase, position: a.mesh.position, distanceToThresholdM: a.world ? -1 : a.s })),
  };
}
