// 3D Cessna 172SP cabin (steam-gauge era, c. 2000) built from primitives, extrusions and
// procedural canvas textures. Body frame: -Z forward, +Y up, +X right, origin at the CG.
// Public entry point: createCockpit(instruments). See docs/architecture.md.
import * as THREE from 'three';
import {
  D2R,
  Merger,
  extrudeZY,
  rrect,
  roundBox,
  xf,
} from './cockpitKit.js';
import { createTextures, makeCanvas } from './cockpitTextures.js';
import { buildExterior } from './cockpitExterior.js';

// Left seat, about 0.8 m above the cushion and far enough back to see the rudder pedals over the yoke.
export const EYE_POSITION = [-0.27, 0.55, 0.05];

// Instrument panel frame: origin on the panel face at y = 0.11, leaning back 8 degrees at the top.
const PANEL_Y0 = 0.11;
const PANEL_Z0 = -0.82;
const PANEL_TILT = 8 * D2R;
const PANEL_HALF_W = 0.55;
const PANEL_TOP = 0.21; // local
const PANEL_BOTTOM = -0.21; // local
const RACK = { x0: -0.058, x1: 0.118, bottom: -0.082 }; // world y for the bottom edge
const RADIO = { x: 0.03, y: 0.14, w: 0.17, h: 0.34 };

/** Panel-local coordinates from (x, world y). */
const P = (x, y) => [x, y - PANEL_Y0];
/** Panel-local z for a world z at world height y (the face leans back, so z shifts with y). */
const localZ = (zWorld, y) => (zWorld - PANEL_Z0 - (y - PANEL_Y0) * Math.sin(PANEL_TILT)) / Math.cos(PANEL_TILT);

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// Control layout (world x / y on the panel).
const SWITCH_Y = -0.03;
const KNOB_Y = -0.052;
const THROTTLE_X = -0.02;
const MIXTURE_X = 0.08;
const FLAP_X = 0.2;
const FLAP_Y = [0.02, -0.007, -0.034, -0.061]; // detent heights
const KEY = { x: -0.135, y: -0.03 };

function createMaterials(T) {
  const std = (o) => new THREE.MeshStandardMaterial(o);
  const glassBase = { transparent: true, depthWrite: false, side: THREE.DoubleSide, roughness: 0.03, metalness: 0 };
  return {
    panel: std({ color: 0x42444a, map: T.plastic, roughness: 0.8 }),
    panelLight: std({ color: 0x45484d, map: T.plastic, roughness: 0.75 }),
    glare: std({ color: 0x0c0c0d, map: T.crinkle, bumpMap: T.crinkleBump, bumpScale: 0.35, roughness: 0.92 }),
    trim: std({ color: 0x8e887b, map: T.plastic, roughness: 0.85 }),
    trimDark: std({ color: 0x3a3936, map: T.plastic, roughness: 0.8 }),
    headliner: std({ color: 0xc8c3b6, map: T.fabricGrey, roughness: 0.95 }),
    carpet: std({ color: 0x4d4c4a, map: T.carpet, roughness: 1 }),
    seatTan: std({ color: 0x9b8566, map: T.fabricTan, roughness: 0.95 }),
    seatGrey: std({ color: 0x5a5c5f, map: T.fabricGrey, roughness: 0.95 }),
    leather: std({ color: 0x7d664c, map: T.leather, bumpMap: T.leatherBump, bumpScale: 0.25, roughness: 0.6 }),
    belt: std({ color: 0x23272f, roughness: 0.9 }),
    black: std({ color: 0x0e0e0f, roughness: 0.6 }),
    bezel: std({ color: 0x131314, roughness: 0.4 }),
    yoke: std({ color: 0x303236, roughness: 0.55 }),
    chrome: std({ color: 0xdadde0, metalness: 1, roughness: 0.14, envMap: T.env, envMapIntensity: 1 }),
    aluminium: std({ color: 0xb6b9bd, metalness: 0.85, roughness: 0.38, envMap: T.env, envMapIntensity: 0.8 }),
    red: std({ color: 0xb01c1c, roughness: 0.5 }),
    knobWhite: std({ color: 0xeeede8, roughness: 0.45 }),
    nonslip: std({ color: 0xffffff, map: T.nonslip, metalness: 0.6, roughness: 0.5 }),
    darkFace: std({ color: 0x0a0a0b, roughness: 0.9 }),
    lens: std({ color: 0xfff6dc, emissive: 0xfff0c8, emissiveIntensity: 0.25, roughness: 0.3 }),
    // exterior
    paint: std({ color: 0xf1f1ec, roughness: 0.32, metalness: 0.1, envMap: T.env, envMapIntensity: 0.6 }),
    spinner: std({ color: 0xe9eaec, roughness: 0.25, metalness: 0.4, envMap: T.env, envMapIntensity: 0.9 }),
    inlet: std({ color: 0x060606, roughness: 0.9 }),
    blade: std({ color: 0x1b1b1d, roughness: 0.45, metalness: 0.4 }),
    bladeWhite: std({ color: 0xf2f2f2, roughness: 0.4 }),
    bladeRed: std({ color: 0xc41a22, roughness: 0.4 }),
    stripeNavy: std({ color: 0x1c3768, roughness: 0.4, metalness: 0.1 }),
    stripeRed: std({ color: 0xa8232a, roughness: 0.4, metalness: 0.1 }),
    gearLeg: std({ color: 0x2c2d30, roughness: 0.5, metalness: 0.6 }),
    tire: std({ color: 0x121213, roughness: 0.95 }),
    navRed: std({ color: 0xff2a2a, emissive: 0xff1010, emissiveIntensity: 0.6, roughness: 0.3 }),
    navGreen: std({ color: 0x20ff60, emissive: 0x10ff40, emissiveIntensity: 0.6, roughness: 0.3 }),
    propDisc: new THREE.MeshBasicMaterial({
      map: T.propDisc,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      opacity: 0,
    }),
    // glass
    gaugeGlass: new THREE.MeshPhysicalMaterial({
      ...glassBase,
      map: T.glint,
      color: 0xffffff,
      envMap: T.env,
      envMapIntensity: 0.9,
      clearcoat: 1,
    }),
    sideGlass: new THREE.MeshPhysicalMaterial({
      ...glassBase,
      color: 0xc8d4d0,
      opacity: 0.05,
      envMap: T.env,
      envMapIntensity: 0.12,
    }),
    windshield: new THREE.MeshPhysicalMaterial({
      ...glassBase,
      color: 0xdfeaf0,
      opacity: 0.04,
      envMap: T.env,
      envMapIntensity: 0.2,
    }),
  };
}

/** Fake cabin bounce light so unlit interior surfaces never go black in shade. */
function liftInterior(M, k = 0.14) {
  for (const key of ['trim', 'trimDark', 'headliner', 'carpet', 'seatTan', 'seatGrey', 'leather', 'panel', 'panelLight']) {
    const m = M[key];
    m.emissive.copy(m.color);
    m.emissiveMap = m.map;
    m.emissiveIntensity = k;
  }
}

function faceMaterial(M, texture, intensity = 0.45) {
  if (!texture) return M.darkFace;
  return new THREE.MeshStandardMaterial({
    map: texture,
    emissiveMap: texture,
    emissive: 0xffffff,
    emissiveIntensity: intensity,
    roughness: 0.85,
  });
}

function invisibleMaterial() {
  return new THREE.MeshBasicMaterial({ visible: false });
}

// ----------------------------------------------------------------------------- placards

function makePlacardTexture() {
  const W = 2048;
  const k = W / (2 * PANEL_HALF_W);
  const H = Math.round((PANEL_TOP - PANEL_BOTTOM) * k);
  const c = makeCanvas(W, H);
  const g = c.getContext('2d');
  const px = (x) => (x + PANEL_HALF_W) * k;
  const py = (y) => (PANEL_TOP - (y - PANEL_Y0)) * k;
  g.clearRect(0, 0, W, H);
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  const txt = (s, x, y, size = 12, color = 'rgba(250,250,246,1)') => {
    g.font = `bold ${size}px Helvetica, Arial, sans-serif`;
    g.fillStyle = color;
    const lines = Array.isArray(s) ? s : [s];
    lines.forEach((line, i) => g.fillText(line, px(x), py(y) + (i - (lines.length - 1) / 2) * (size + 1)));
  };
  // switch row
  const sw = [
    [-0.525, 'MASTER'],
    [-0.47, 'AVIONICS'],
    [-0.415, 'BCN'],
    [-0.37, 'LAND'],
    [-0.325, 'TAXI'],
    [-0.28, 'NAV'],
    [-0.235, 'STROBE'],
    [-0.19, ['PITOT', 'HEAT']],
  ];
  for (const [x, label] of sw) txt(label, x, SWITCH_Y - 0.032, 11);
  txt('BAT', -0.534, SWITCH_Y + 0.024, 8);
  txt('ALT', -0.516, SWITCH_Y + 0.024, 8);
  // ignition key legend
  txt('OFF', KEY.x - 0.03, KEY.y - 0.012, 8);
  txt('R', KEY.x - 0.02, KEY.y + 0.026, 8);
  txt('L', KEY.x + 0.02, KEY.y + 0.026, 8);
  txt('BOTH', KEY.x + 0.034, KEY.y - 0.012, 8);
  txt('START', KEY.x, KEY.y - 0.032, 8);
  txt('PRIMER', -0.075, -0.075, 8);
  // engine controls and flap gate
  txt('THROTTLE', THROTTLE_X, -0.091, 8);
  txt('MIXTURE', MIXTURE_X, -0.091, 8);
  txt('FLAPS', FLAP_X, 0.047, 10);
  ['0', '10', '20', 'FULL'].forEach((s, i) => txt(s, FLAP_X + 0.036, FLAP_Y[i], 10));
  // circuit breakers + Hobbs
  txt('CIRCUIT BREAKERS', 0.4, -0.043, 8);
  g.fillStyle = '#050505';
  g.fillRect(px(0.355), py(0.14), 0.075 * k, 0.024 * k);
  g.font = 'bold 22px monospace';
  g.fillStyle = '#e8e8e0';
  g.fillText('0123.4', px(0.3925), py(0.128));
  txt('HOBBS', 0.3925, 0.155, 8);
  // right-hand placards
  txt(['NORMAL CATEGORY OPERATION', 'NO ACROBATIC MANEUVERS'], 0.25, 0.14, 7);
  txt('NO SMOKING', 0.48, 0.14, 8);
  txt('SKYHAWK', 0.31, 0.262, 14, 'rgba(210,210,205,0.75)');
  txt('MAP LT', 0.19, 0.075, 7);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

function makeFuelPlateTexture() {
  const c = makeCanvas(256, 192);
  const g = c.getContext('2d');
  g.fillStyle = '#0c0c0d';
  g.fillRect(0, 0, 256, 192);
  g.fillStyle = '#e8e8e2';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.font = 'bold 22px Helvetica, Arial, sans-serif';
  g.fillText('FUEL', 128, 24);
  g.font = 'bold 20px Helvetica, Arial, sans-serif';
  g.fillText('OFF', 128, 172);
  g.fillText('LEFT', 36, 96);
  g.fillText('RIGHT', 222, 96);
  g.fillText('BOTH', 128, 62);
  g.strokeStyle = '#e8e8e2';
  g.lineWidth = 3;
  g.beginPath();
  g.arc(128, 100, 52, 0, Math.PI * 2);
  g.stroke();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// ----------------------------------------------------------------------------- panel

function addGauge(ctx, name, cx, cy, { outer = 0.088, face = 0.08, square = false } = {}) {
  const { M, pm, itex, panelFrame } = ctx;
  const [lx, ly] = P(cx, cy);
  const half = face / 2;
  const shape = rrect(outer, outer, 0.01);
  const hole = new THREE.Path();
  if (square) {
    hole.moveTo(-half, -half);
    hole.lineTo(half, -half);
    hole.lineTo(half, half);
    hole.lineTo(-half, half);
    hole.closePath();
  } else {
    hole.absarc(0, 0, half + 0.0015, 0, Math.PI * 2, true);
  }
  shape.holes.push(hole);
  const bezel = new THREE.ExtrudeGeometry(shape, {
    depth: 0.011,
    bevelEnabled: true,
    bevelThickness: 0.001,
    bevelSize: 0.001,
    bevelSegments: 1,
    curveSegments: 14,
  });
  pm.add(bezel, M.bezel, xf([lx, ly, 0]));
  const faceGeo = square ? new THREE.PlaneGeometry(face, face) : new THREE.CircleGeometry(half, 44);
  const mesh = new THREE.Mesh(faceGeo, faceMaterial(M, itex[name]));
  mesh.position.set(lx, ly, 0.003);
  mesh.name = `gauge-${name}`;
  panelFrame.add(mesh);
  const glassGeo = square ? new THREE.PlaneGeometry(face, face) : new THREE.CircleGeometry(half + 0.001, 44);
  pm.add(glassGeo, M.gaugeGlass, xf([lx, ly, 0.0075]), { order: 3, recv: false });
  if (!square) {
    pm.add(new THREE.TorusGeometry(half + 0.0012, 0.0014, 6, 36), M.chrome, xf([lx, ly, 0.0105]));
  }
  const o = outer / 2 - 0.005;
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      pm.cyl(M.chrome, 0.0022, 0.0022, 0.003, [lx + sx * o, ly + sy * o, 0.0125], 'z', 6);
    }
  }
}

function addRocker(ctx, x, y, mat, tilt) {
  const { M, pm } = ctx;
  const [lx, ly] = P(x, y);
  pm.box(M.bezel, 0.028, 0.038, 0.004, [lx, ly, 0.002]);
  pm.box(mat, 0.019, 0.028, 0.011, [lx, ly, 0.008], [tilt, 0, 0]);
}

function addHotspot(ctx, parent, action, size, pos) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(size[0], size[1], size[2]), ctx.hotMat);
  mesh.position.set(pos[0], pos[1], pos[2]);
  mesh.userData.action = action;
  mesh.name = `hotspot-${action}`;
  parent.add(mesh);
  ctx.hotspots.push({ object: mesh, action });
  return mesh;
}

function buildPanel(ctx) {
  const { M, itex, group, A } = ctx;
  const vib = new THREE.Group();
  vib.name = 'vibration';
  group.add(vib);
  A.vib = vib;
  const panelFrame = new THREE.Group();
  panelFrame.name = 'panel';
  panelFrame.position.set(0, PANEL_Y0, PANEL_Z0);
  panelFrame.rotation.x = PANEL_TILT;
  vib.add(panelFrame);
  ctx.panelFrame = panelFrame;
  const pm = new Merger();
  ctx.pm = pm;

  // panel face with the radio-rack notch open at the top (hidden under the glareshield)
  const s = new THREE.Shape();
  const nb = RACK.bottom - PANEL_Y0;
  s.moveTo(-PANEL_HALF_W, PANEL_BOTTOM);
  s.lineTo(PANEL_HALF_W, PANEL_BOTTOM);
  s.lineTo(PANEL_HALF_W, PANEL_TOP);
  s.lineTo(RACK.x1, PANEL_TOP);
  s.lineTo(RACK.x1, nb);
  s.lineTo(RACK.x0, nb);
  s.lineTo(RACK.x0, PANEL_TOP);
  s.lineTo(-PANEL_HALF_W, PANEL_TOP);
  s.closePath();
  const face = new THREE.ExtrudeGeometry(s, { depth: 0.03, bevelEnabled: false });
  face.translate(0, 0, -0.03);
  // The face receives the glareshield's shadow but casts none: at ~7 mm shadow texels, self-shadowing
  // showed as jagged black patches that crawled as the aircraft moved.
  pm.add(face, M.panel, null, { uv: 8 });

  // radio rack: dark tunnel, faceplate recessed behind the panel
  const rw = RACK.x1 - RACK.x0;
  const rcx = (RACK.x0 + RACK.x1) / 2;
  const rh = PANEL_TOP - nb;
  const rcy = (PANEL_TOP + nb) / 2;
  pm.box(M.black, rw + 0.008, rh, 0.004, [rcx, rcy, -0.032]);
  pm.box(M.black, 0.004, rh, 0.03, [RACK.x0 - 0.002, rcy, -0.015]);
  pm.box(M.black, 0.004, rh, 0.03, [RACK.x1 + 0.002, rcy, -0.015]);
  pm.box(M.black, rw + 0.008, 0.004, 0.03, [rcx, nb - 0.002, -0.015]);
  pm.box(M.aluminium, 0.003, rh - 0.01, 0.002, [RACK.x0 + 0.001, rcy, 0.001]);
  pm.box(M.aluminium, 0.003, rh - 0.01, 0.002, [RACK.x1 - 0.001, rcy, 0.001]);
  const radio = new THREE.Mesh(new THREE.PlaneGeometry(RADIO.w, RADIO.h), faceMaterial(M, itex.radio, 0.5));
  radio.position.set(RADIO.x, RADIO.y - PANEL_Y0, -0.012);
  radio.name = 'radio';
  panelFrame.add(radio);

  // instruments
  addGauge(ctx, 'asi', -0.37, 0.205);
  addGauge(ctx, 'ai', -0.28, 0.205);
  addGauge(ctx, 'alt', -0.19, 0.205);
  addGauge(ctx, 'tc', -0.37, 0.115);
  addGauge(ctx, 'hi', -0.28, 0.115);
  addGauge(ctx, 'vsi', -0.19, 0.115);
  addGauge(ctx, 'cdi', -0.1, 0.205);
  addGauge(ctx, 'tach', -0.1, 0.115);
  addGauge(ctx, 'clock', -0.47, 0.215, { outer: 0.068, face: 0.06 });
  addGauge(ctx, 'engine', -0.47, 0.07, { outer: 0.117, face: 0.11, square: true });

  // Kollsman knob at the bottom-left corner of the altimeter bezel
  {
    const [kx, ky] = P(-0.2245, 0.1715);
    pm.cyl(M.chrome, 0.0035, 0.0035, 0.012, [kx, ky, 0.006], 'z', 8);
    pm.cyl(M.black, 0.0068, 0.0068, 0.008, [kx, ky, 0.016], 'z', 14);
    addHotspot(ctx, panelFrame, 'kollsman-up', [0.022, 0.012, 0.03], [kx, ky + 0.0065, 0.014]);
    addHotspot(ctx, panelFrame, 'kollsman-down', [0.022, 0.012, 0.03], [kx, ky - 0.0065, 0.014]);
  }

  // blank copilot-side cover plates
  for (const x of [0.22, 0.31, 0.4, 0.49]) {
    const [lx, ly] = P(x, 0.205);
    pm.cyl(M.panelLight, 0.04, 0.04, 0.004, [lx, ly, 0.002], 'z', 30, { uv: 8 });
    for (const a of [0.8, 2.4, 4.0, 5.5]) {
      pm.cyl(M.chrome, 0.002, 0.002, 0.003, [lx + Math.cos(a) * 0.034, ly + Math.sin(a) * 0.034, 0.0045], 'z', 6);
    }
  }

  // glovebox door
  {
    const [lx, ly] = P(0.405, 0.03);
    pm.add(roundBox(0.25, 0.115, 0.014, 0.01, 0.004), M.panelLight, xf([lx, ly, 0.001]), { uv: 8 });
    pm.box(M.black, 0.05, 0.012, 0.012, [lx, ly + 0.04, 0.008]);
    pm.cyl(M.chrome, 0.005, 0.005, 0.004, [lx, ly + 0.01, 0.009], 'z', 10);
  }

  // switches: master (split red/black), avionics, lights, pitot heat
  addRocker(ctx, -0.534, SWITCH_Y, M.red, -0.22);
  addRocker(ctx, -0.516, SWITCH_Y, M.black, -0.22);
  const rockers = [
    [-0.47, -0.22],
    [-0.415, -0.22],
    [-0.37, 0.22],
    [-0.325, 0.22],
    [-0.28, -0.22],
    [-0.235, -0.22],
    [-0.19, 0.22],
  ];
  for (const [x, t] of rockers) addRocker(ctx, x, SWITCH_Y, M.black, t);

  // magneto key switch
  {
    const [kx, ky] = P(KEY.x, KEY.y);
    pm.cyl(M.chrome, 0.016, 0.016, 0.006, [kx, ky, 0.003], 'z', 20);
    pm.cyl(M.black, 0.011, 0.011, 0.01, [kx, ky, 0.009], 'z', 16);
    const key = new THREE.Group();
    key.position.set(kx, ky, 0.016);
    const km = new Merger();
    km.box(M.chrome, 0.006, 0.026, 0.003, [0, 0.004, 0]);
    km.box(M.black, 0.017, 0.022, 0.005, [0, 0.016, 0.003]);
    km.build(key);
    panelFrame.add(key);
    A.key = key;
  }

  // primer
  {
    const [lx, ly] = P(-0.075, -0.045);
    pm.cyl(M.chrome, 0.011, 0.011, 0.008, [lx, ly, 0.004], 'z', 16);
    pm.cyl(M.black, 0.0085, 0.0085, 0.028, [lx, ly, 0.022], 'z', 14);
    pm.sphere(M.black, 0.0085, [lx, ly, 0.036], 10);
  }

  // circuit breakers
  for (let r = 0; r < 2; r++) {
    for (let c = 0; c < 19; c++) {
      const [lx, ly] = P(0.265 + c * 0.0138, -0.056 - r * 0.017);
      pm.cyl(M.bezel, 0.0042, 0.0042, 0.012, [lx, ly, 0.006], 'z', 8);
      if ((c + r * 3) % 5 === 0) pm.cyl(M.knobWhite, 0.0042, 0.0042, 0.002, [lx, ly, 0.0125], 'z', 8);
    }
  }

  // flap gate (slotted plate)
  {
    const [lx, ly] = P(FLAP_X, (FLAP_Y[0] + FLAP_Y[3]) / 2);
    pm.box(M.bezel, 0.02, 0.114, 0.004, [lx, ly, 0.002]);
    pm.box(M.black, 0.006, 0.1, 0.002, [lx, ly, 0.005]);
    for (const y of FLAP_Y) {
      const [tx, ty] = P(FLAP_X + 0.014, y);
      pm.box(M.knobWhite, 0.006, 0.002, 0.002, [tx, ty, 0.004]);
    }
  }

  // placards (transparent overlay)
  const placardMat = new THREE.MeshStandardMaterial({
    map: makePlacardTexture(),
    transparent: true,
    depthWrite: false,
    roughness: 0.85,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const placard = new THREE.Mesh(new THREE.PlaneGeometry(2 * PANEL_HALF_W, PANEL_TOP - PANEL_BOTTOM), placardMat);
  placard.position.set(0, (PANEL_TOP + PANEL_BOTTOM) / 2, 0.0008);
  placard.renderOrder = 2;
  panelFrame.add(placard);

  // moving controls --------------------------------------------------------------------
  const knobs = (name, x, build) => {
    const g = new THREE.Group();
    g.name = name;
    const [lx, ly] = P(x, KNOB_Y);
    g.position.set(lx, ly, 0);
    const km = new Merger();
    build(km);
    km.build(g);
    panelFrame.add(g);
    return g;
  };
  A.throttle = knobs('throttle', THROTTLE_X, (km) => {
    km.cyl(M.chrome, 0.0045, 0.0045, 0.14, [0, 0, -0.07], 'z', 10);
    const knob = new THREE.LatheGeometry(
      [
        [0.001, 0],
        [0.021, 0.0],
        [0.0235, 0.006],
        [0.0225, 0.019],
        [0.017, 0.029],
        [0.009, 0.033],
        [0.001, 0.034],
      ].map(([r, y]) => new THREE.Vector2(r, y)),
      28,
    );
    knob.rotateX(Math.PI / 2);
    km.add(knob, M.black);
  });
  A.mixture = knobs('mixture', MIXTURE_X, (km) => {
    km.cyl(M.chrome, 0.0045, 0.0045, 0.14, [0, 0, -0.07], 'z', 10);
    const teeth = 16;
    const sh = new THREE.Shape();
    for (let i = 0; i < teeth * 4; i++) {
      const a = (i / (teeth * 4)) * Math.PI * 2;
      const r = Math.floor(i / 2) % 2 ? 0.0145 : 0.0168;
      if (i === 0) sh.moveTo(Math.cos(a) * r, Math.sin(a) * r);
      else sh.lineTo(Math.cos(a) * r, Math.sin(a) * r);
    }
    sh.closePath();
    km.add(new THREE.ExtrudeGeometry(sh, { depth: 0.032, bevelEnabled: false }), M.red);
    km.cyl(M.red, 0.0095, 0.0095, 0.006, [0, 0, 0.035], 'z', 14);
  });
  {
    const g = new THREE.Group();
    g.name = 'flap-lever';
    const [lx, ly] = P(FLAP_X, FLAP_Y[0]);
    g.position.set(lx, ly, 0.003);
    const lm = new Merger();
    lm.cyl(M.chrome, 0.0035, 0.0035, 0.07, [0, 0, 0.01], 'z', 8);
    lm.add(
      extrudeZY(
        [
          [0.034, -0.0075],
          [0.034, 0.0075],
          [0.062, 0.0045],
          [0.07, 0],
          [0.062, -0.0045],
        ],
        -0.012,
        0.012,
      ),
      M.knobWhite,
    );
    lm.build(g);
    panelFrame.add(g);
    A.flapLever = g;
    A.flapLeverY0 = ly;
  }

  // hotspots on the panel
  addHotspot(ctx, panelFrame, 'engine-toggle', [0.07, 0.065, 0.05], [...P(-0.525, SWITCH_Y), 0.012]);
  addHotspot(ctx, panelFrame, 'engine-toggle', [0.05, 0.055, 0.05], [...P(KEY.x, KEY.y), 0.012]);
  {
    const gy0 = FLAP_Y[0] + 0.015;
    const gy1 = FLAP_Y[3] - 0.015;
    const mid = (gy0 + gy1) / 2;
    const [fx, fyU] = P(FLAP_X + 0.02, (gy0 + mid) / 2);
    const [, fyD] = P(FLAP_X, (mid + gy1) / 2);
    addHotspot(ctx, panelFrame, 'flaps-up', [0.09, gy0 - mid, 0.06], [fx, fyU, 0.03]);
    addHotspot(ctx, panelFrame, 'flaps-down', [0.09, mid - gy1, 0.06], [fx, fyD, 0.03]);
  }
  {
    // Radio swap buttons from the faceplate layout fractions (top of canvas = 0).
    const frac = (f) => RADIO.y + RADIO.h / 2 - f * RADIO.h; // world y at canvas fraction f
    const bx = RADIO.x + RADIO.w * 0.2; // right ~60% of the faceplate
    const bw = RADIO.w * 0.6;
    const addSwap = (action, f0, f1) => {
      const [lx, ly] = P(bx, (frac(f0) + frac(f1)) / 2);
      addHotspot(ctx, panelFrame, action, [bw, frac(f0) - frac(f1), 0.05], [lx, ly, 0.0]);
    };
    addSwap('com1-swap', 0.12, 0.21);
    addSwap('nav1-swap', 0.21, 0.3);
  }

  pm.build(panelFrame);
}

function buildGlareshield(ctx) {
  const { M, A } = ctx;
  const gm = new Merger();
  const profile = [
    [-0.735, 0.285],
    [-0.722, 0.303],
    [-0.73, 0.322],
    [-0.78, 0.334],
    [-0.86, 0.341],
    [-0.95, 0.342],
    [-1.0, 0.338],
    [-1.0, 0.28],
    [-0.8, 0.28],
  ];
  gm.add(extrudeZY(profile, -PANEL_HALF_W, PANEL_HALF_W, { smooth: true }), M.glare, null, { uv: 8, cast: true });
  // defroster slots and a speaker grille on top
  for (const x of [-0.42, -0.3, -0.18, 0.18, 0.3, 0.42]) {
    gm.box(M.black, 0.09, 0.0015, 0.012, [x, 0.3425, -0.93]);
  }
  gm.box(M.black, 0.08, 0.0015, 0.03, [0, 0.3425, -0.88]);
  gm.build(A.vib);
}

// ----------------------------------------------------------------------------- yokes, pedals, pedestal

// Yoke wheel distance from the panel: a short column keeps the wheel in view, even fully pulled back.
const YOKE_Z = -0.6;

function buildYoke(ctx, sx, isLeft) {
  const { M } = ctx;
  const g = new THREE.Group();
  g.name = isLeft ? 'yoke-left' : 'yoke-right';
  const ym = new Merger();
  ym.cyl(M.chrome, 0.017, 0.017, 0.4, [0, 0, -0.24], 'z', 14);
  ym.cyl(M.black, 0.024, 0.026, 0.05, [0, 0, -0.03], 'z', 16);
  const curve = new THREE.CatmullRomCurve3(
    [
      [-0.138, 0.125, 0.026],
      [-0.152, 0.088, 0.02],
      [-0.147, 0.047, 0.012],
      [-0.112, 0.014, 0.006],
      [-0.056, -0.007, 0.002],
      [0, -0.012, 0],
      [0.056, -0.007, 0.002],
      [0.112, 0.014, 0.006],
      [0.147, 0.047, 0.012],
      [0.152, 0.088, 0.02],
      [0.138, 0.125, 0.026],
    ].map((p) => new THREE.Vector3(...p)),
  );
  ym.add(new THREE.TubeGeometry(curve, 56, 0.0145, 10, false), M.yoke);
  for (const x of [-0.138, 0.138]) ym.sphere(M.yoke, 0.0145, [x, 0.125, 0.026], 10);
  ym.add(roundBox(0.125, 0.08, 0.022, 0.016, 0.006), M.black, xf([0, 0.012, 0.016]));
  ym.box(M.chrome, 0.07, 0.006, 0.002, [0, 0.0, 0.028]);
  ym.box(M.black, 0.03, 0.05, 0.03, [0, -0.012, -0.01]);
  // mic switch on the left horn
  ym.cyl(M.red, 0.0065, 0.0065, 0.008, [-0.147, 0.075, 0.03], 'z', 10);
  ym.build(g);
  g.position.set(sx * 0.28, 0.03, YOKE_Z);
  if (isLeft) {
    const hs = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.04, 0.05), ctx.hotMat);
    hs.position.set(-0.147, 0.075, 0.03);
    hs.userData.action = 'atc-menu';
    hs.name = 'hotspot-atc-menu';
    g.add(hs);
    ctx.hotspots.push({ object: hs, action: 'atc-menu' });
  }
  ctx.group.add(g);
  return g;
}

// Pedals hang from a bar under the panel, their tops about 0.45 m above the floor (y -0.69), so the
// whole pedal face shows at the bottom of the default view.
const PEDAL_Y = -0.42;

function buildPedals(ctx) {
  const { M, A } = ctx;
  A.pedals = [];
  for (const xc of [-0.27, 0.27]) {
    for (const side of [-1, 1]) {
      const g = new THREE.Group();
      g.position.set(xc + side * 0.105, PEDAL_Y, -0.75);
      const pm = new Merger();
      pm.box(M.aluminium, 0.024, 0.024, 0.24, [0, 0.02, -0.12]);
      pm.box(M.aluminium, 0.1, 0.13, 0.012, [0, 0.085, 0.0], [0.4, 0, 0]);
      pm.box(M.black, 0.092, 0.115, 0.004, [0, 0.085, 0.008], [0.4, 0, 0]);
      pm.box(M.aluminium, 0.1, 0.012, 0.03, [0, 0.015, 0.0]);
      pm.build(g);
      const brake = new THREE.Group();
      brake.position.set(0, 0.145, 0.025);
      const bm = new Merger();
      bm.box(M.black, 0.09, 0.05, 0.014, [0, 0.02, 0.008], [0.25, 0, 0]);
      bm.box(M.aluminium, 0.012, 0.014, 0.02, [-0.04, 0, 0]);
      bm.build(brake);
      g.add(brake);
      ctx.group.add(g);
      A.pedals.push({ g, side, brake, z0: -0.75 });
    }
  }
}

const SLOPE = 0.72; // pedestal top: y drops 0.72 m per metre toward the pilot
const pedestalY = (z) => -0.3 - SLOPE * (z + 0.55);

function buildPedestal(ctx) {
  const { M, A, group } = ctx;
  const ped = new Merger();
  const surface = Math.atan(SLOPE);
  ped.add(
    extrudeZY(
      [
        [-0.85, pedestalY(-0.85)],
        [-0.3, pedestalY(-0.3)],
        [-0.3, -0.68],
        [-0.85, -0.68],
      ],
      -0.1,
      0.1,
    ),
    M.trim,
    null,
    { uv: 5 }, // no shadow: it only fell on the lower panel, as flickering black patches
  );
  // trim wheel slot and position scale
  ped.box(M.black, 0.04, 0.003, 0.17, [0, pedestalY(-0.55) + 0.001, -0.55], [surface, 0, 0]);
  for (const [z, w] of [
    [-0.64, 0.02],
    [-0.595, 0.012],
    [-0.5, 0.012],
  ]) {
    ped.box(M.knobWhite, w, 0.002, 0.003, [0.075, pedestalY(z) + 0.002, z], [surface, 0, 0]);
  }
  ped.box(M.black, 0.01, 0.002, 0.15, [0.075, pedestalY(-0.57) + 0.001, -0.57], [surface, 0, 0]);
  // fuel selector plate and handle
  const fz = -0.35;
  ped.add(roundBox(0.1, 0.012, 0.085, 0.01, 0.004), M.black, xf([0, pedestalY(fz) + 0.002, fz], [surface, 0, 0]));
  ped.cyl(M.chrome, 0.009, 0.009, 0.012, [0, pedestalY(fz) + 0.012, fz - 0.005]);
  ped.build(group);

  const plate = new THREE.Mesh(
    new THREE.PlaneGeometry(0.09, 0.07),
    new THREE.MeshStandardMaterial({ map: makeFuelPlateTexture(), roughness: 0.8 }),
  );
  plate.rotation.x = -Math.PI / 2 + surface;
  plate.position.set(0, pedestalY(fz) + 0.0105, fz);
  group.add(plate);
  const handle = new THREE.Group();
  handle.position.set(0, pedestalY(fz) + 0.02, fz - 0.005);
  const hm = new Merger();
  hm.box(M.black, 0.016, 0.014, 0.07, [0, 0, -0.025]);
  hm.box(M.knobWhite, 0.018, 0.002, 0.012, [0, 0.008, -0.055]);
  hm.build(handle);
  group.add(handle);

  // elevator trim wheel (knurled), axis along x
  const wheel = new THREE.Group();
  wheel.position.set(0, -0.3, -0.55);
  const wm = new Merger();
  const sh = new THREE.Shape();
  const n = 160;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    const r = Math.floor(i / 2) % 2 ? 0.0645 : 0.07;
    if (i === 0) sh.moveTo(Math.cos(a) * r, Math.sin(a) * r);
    else sh.lineTo(Math.cos(a) * r, Math.sin(a) * r);
  }
  sh.closePath();
  const wg = new THREE.ExtrudeGeometry(sh, { depth: 0.03, bevelEnabled: false });
  wg.rotateY(Math.PI / 2);
  wg.translate(-0.015, 0, 0);
  wm.add(wg, M.black);
  wm.cyl(M.chrome, 0.014, 0.014, 0.036, [0, 0, 0], 'x', 12);
  wm.box(M.knobWhite, 0.032, 0.012, 0.006, [0, 0.062, 0]);
  wm.box(M.knobWhite, 0.032, 0.006, 0.012, [0, -0.062, 0]);
  wm.build(wheel);
  group.add(wheel);
  A.trimWheel = wheel;

  const ind = new THREE.Group();
  const im = new Merger();
  im.box(M.red, 0.026, 0.004, 0.012, [0, 0, 0]);
  im.build(ind);
  ind.rotation.x = surface;
  group.add(ind);
  A.trimIndicator = ind;
}

function buildLowerPanel(ctx) {
  const { M, A, group } = ctx;
  const lm = new Merger();
  // knee panel / firewall cover under the instrument panel
  lm.box(M.panel, 1.1, 0.58, 0.12, [0, -0.39, -0.91], [0, 0, 0], { uv: 6 });
  lm.box(M.trimDark, 1.1, 0.012, 0.012, [0, -0.1, -0.846]);
  lm.build(group);

  // parking brake handle (pull to set)
  const g = new THREE.Group();
  g.position.set(-0.4, -0.12, -0.85);
  const pm = new Merger();
  pm.cyl(M.chrome, 0.004, 0.004, 0.2, [0, 0, -0.1], 'z', 8);
  pm.cyl(M.chrome, 0.011, 0.011, 0.01, [0, 0, 0.002], 'z', 12);
  pm.box(M.black, 0.052, 0.014, 0.014, [0, 0, 0.034]);
  pm.cyl(M.black, 0.0085, 0.0085, 0.02, [0, 0, 0.02], 'z', 10);
  pm.build(g);
  group.add(g);
  A.parkingBrake = g;
  ctx.hotspotsParking = addHotspot(ctx, group, 'parking-brake', [0.07, 0.05, 0.09], [-0.4, -0.12, -0.8]);
}

// ----------------------------------------------------------------------------- cabin

function buildCabin(ctx) {
  const { M, group } = ctx;
  const sm = new Merger();
  const vertical = { uv: 3 };

  // floor
  sm.box(M.carpet, 1.1, 0.02, 2.1, [0, -0.69, 0.2], [0, 0, 0], { uv: 4 });
  // seat rails
  for (const xc of [-0.27, 0.27]) {
    for (const dx of [-0.17, 0.17]) sm.cyl(M.aluminium, 0.012, 0.012, 0.9, [xc + dx, -0.665, 0.0], 'z', 8);
  }

  // side walls (inner trim) with window openings, mirrored for the left side
  const wallPoly = [
    [-1.0, -0.68],
    [1.25, -0.68],
    [1.25, 0.86],
    [-0.58, 0.86],
    [-1.0, 0.32],
  ];
  const frontWin = [
    [-0.6, 0.25],
    [0.3, 0.25],
    [0.3, 0.78],
    [-0.6, 0.78],
  ];
  const rearWin = [
    [0.48, 0.32],
    [1.08, 0.32],
    [1.08, 0.7],
    [0.48, 0.7],
  ];
  const wallGeo = extrudeZY(wallPoly, 0.55, 0.59, { holes: [frontWin, rearWin] });
  const ridge = (z0, z1, y0, y1, mat = M.black) => {
    // window rubber seal strips around a rectangular opening
    const t = 0.014;
    return [
      [mat, t, 0.012, z1 - z0 + 0.024, [0.552, y0 - 0.006, (z0 + z1) / 2]],
      [mat, t, 0.012, z1 - z0 + 0.024, [0.552, y1 + 0.006, (z0 + z1) / 2]],
      [mat, t, y1 - y0, 0.012, [0.552, (y0 + y1) / 2, z0 - 0.006]],
      [mat, t, y1 - y0, 0.012, [0.552, (y0 + y1) / 2, z1 + 0.006]],
    ];
  };
  for (const sx of [1, -1]) {
    const mir = xf([0, 0, 0], [0, 0, 0], [sx, 1, 1]);
    sm.add(wallGeo, M.trim, mir, { uv: 3 });
    const add = (mat, w, h, d, p, rot = [0, 0, 0], opts = vertical) => sm.add(new THREE.BoxGeometry(w, h, d), mat, new THREE.Matrix4().multiplyMatrices(mir, xf(p, rot)), opts);
    for (const [mat, w, h, d, p] of [
      ...ridge(-0.6, 0.3, 0.25, 0.78),
      ...ridge(0.48, 1.08, 0.32, 0.7),
    ]) {
      add(mat, w, h, d, p, [0, 0, 0], {});
    }
    // lower door kick panel, door seams, scuff plate; all stand clear of the wall face at x = 0.55
    // (a shared face z-fights into flickering dark wedges)
    add(M.carpet, 0.006, 0.3, 1.6, [0.544, -0.52, 0.1], [0, 0, 0], { uv: 4 }); // carpeted, like the floor
    add(M.black, 0.005, 1.3, 0.005, [0.5455, 0.1, -0.64], [0, 0, 0], {});
    add(M.black, 0.005, 1.3, 0.005, [0.5455, 0.1, 0.36], [0, 0, 0], {});
    add(M.black, 0.005, 0.005, 1.0, [0.539, -0.5, -0.14], [0, 0, 0], {});
    sm.add(new THREE.BoxGeometry(0.13, 0.02, 0.96), M.nonslip, new THREE.Matrix4().multiplyMatrices(mir, xf([0.505, -0.635, -0.14])), { uv: 6 });
    // armrest + pull cup, door latch handle, map pocket
    sm.add(roundBox(0.07, 0.045, 0.46, 0.02, 0.008), M.leather, new THREE.Matrix4().multiplyMatrices(mir, xf([0.515, 0.045, -0.06])), { uv: 4 });
    add(M.black, 0.018, 0.02, 0.1, [0.545, 0.0, -0.3], [0, 0, 0], {});
    add(M.chrome, 0.014, 0.012, 0.09, [0.535, 0.145, 0.2], [0, 0, 0.0], {});
    add(M.black, 0.016, 0.03, 0.03, [0.543, 0.145, 0.245], [0, 0, 0], {});
    sm.add(roundBox(0.055, 0.2, 0.5, 0.02, 0.008), M.trimDark, new THREE.Matrix4().multiplyMatrices(mir, xf([0.525, -0.34, -0.15])), { uv: 4 });
    add(M.black, 0.056, 0.006, 0.46, [0.525, -0.246, -0.15], [0.0, 0, 0], {});
    // A-pillar trim
    sm.beam(M.trimDark, [sx * 0.565, 0.32, -1.0], [sx * 0.565, 0.84, -0.58], 0.06, 0.05, { uv: 4 });
    // rear window posts / B-pillar
    add(M.trimDark, 0.04, 0.55, 0.06, [0.57, 0.5, 0.39], [0, 0, 0], {});
  }

  // headliner with cove, front header, rear bulkhead
  sm.box(M.headliner, 1.1, 0.02, 1.85, [0, 0.87, 0.325], [0, 0, 0], { uv: 5 });
  for (const sx of [-1, 1]) {
    sm.box(M.headliner, 0.12, 0.02, 1.85, [sx * 0.5, 0.83, 0.325], [0, 0, sx * -0.65], { uv: 5 });
  }
  sm.box(M.glare, 1.1, 0.07, 0.14, [0, 0.82, -0.56], [0, 0, 0], { uv: 8 });
  const rear = new THREE.Shape();
  rear.moveTo(-0.55, -0.68);
  rear.lineTo(0.55, -0.68);
  rear.lineTo(0.55, 0.86);
  rear.lineTo(-0.55, 0.86);
  rear.closePath();
  const hole = new THREE.Path();
  hole.moveTo(-0.34, 0.2);
  hole.lineTo(0.34, 0.2);
  hole.lineTo(0.3, 0.7);
  hole.lineTo(-0.3, 0.7);
  hole.closePath();
  rear.holes.push(hole);
  const rearGeo = new THREE.ExtrudeGeometry(rear, { depth: 0.04, bevelEnabled: false });
  rearGeo.translate(0, 0, 1.25);
  sm.add(rearGeo, M.trim, null, { uv: 3 });
  sm.box(M.trimDark, 0.76, 0.03, 0.03, [0, 0.2, 1.24]);
  sm.box(M.trimDark, 0.76, 0.03, 0.03, [0, 0.7, 1.24]);

  // overhead vents and dome light
  for (const x of [-0.22, 0.22]) {
    const torus = new THREE.TorusGeometry(0.03, 0.006, 8, 24);
    torus.rotateX(Math.PI / 2);
    sm.add(torus, M.black, xf([x, 0.855, -0.3]));
    sm.sphere(M.black, [0.022, 0.014, 0.022], [x, 0.852, -0.3], 10);
  }
  sm.cyl(M.chrome, 0.046, 0.046, 0.006, [0, 0.853, 0.25], 'y', 20);
  sm.cyl(M.lens, 0.04, 0.04, 0.008, [0, 0.848, 0.25], 'y', 20);

  // sun visors, stowed down at a slant
  for (const sx of [-1, 1]) {
    sm.add(roundBox(0.32, 0.012, 0.17, 0.02, 0.005), M.seatGrey, xf([sx * 0.27, 0.835, -0.5], [0.34, 0, 0]), { uv: 3 });
    sm.cyl(M.chrome, 0.004, 0.004, 0.06, [sx * 0.27, 0.852, -0.58], 'x', 6);
  }

  // door/seat extras: seat belts
  for (const sx of [-1, 1]) {
    sm.beam(M.belt, [sx * 0.53, 0.76, 0.42], [sx * 0.3, -0.15, 0.17], 0.048, 0.005);
    sm.box(M.chrome, 0.035, 0.05, 0.012, [sx * 0.295, -0.18, 0.17], [0, 0, 0]);
  }

  // seats
  const seat = (xc) => {
    sm.add(roundBox(0.46, 0.1, 0.48, 0.03, 0.015), M.seatTan, xf([xc, -0.3, -0.05]), { uv: 6 });
    for (const dx of [-0.205, 0.205]) {
      sm.add(roundBox(0.06, 0.125, 0.48, 0.025, 0.012), M.seatGrey, xf([xc + dx, -0.288, -0.05]), { uv: 6 });
    }
    sm.box(M.trimDark, 0.42, 0.33, 0.42, [xc, -0.515, -0.02]);
    const base = xf([xc, -0.25, 0.18], [8 * D2R, 0, 0]);
    const part = (geo, mat, local, uv = 6) => sm.add(geo, mat, new THREE.Matrix4().multiplyMatrices(base, local), { uv });
    part(roundBox(0.42, 0.68, 0.1, 0.035, 0.015), M.seatTan, xf([0, 0.34, 0.05]));
    for (const dx of [-0.2, 0.2]) part(roundBox(0.07, 0.68, 0.12, 0.03, 0.012), M.seatGrey, xf([dx, 0.34, 0.055]));
    part(roundBox(0.24, 0.18, 0.075, 0.045, 0.02), M.seatTan, xf([0, 0.79, 0.045]));
    for (const dx of [-0.05, 0.05]) {
      sm.add(new THREE.CylinderGeometry(0.007, 0.007, 0.08, 6), M.chrome, new THREE.Matrix4().multiplyMatrices(base, xf([dx, 0.7, 0.05])));
    }
  };
  seat(-0.27);
  seat(0.27);
  // rear bench
  sm.add(roundBox(1.0, 0.1, 0.5, 0.03, 0.015), M.seatTan, xf([0, -0.3, 0.88]), { uv: 6 });
  sm.box(M.trimDark, 0.98, 0.33, 0.46, [0, -0.515, 0.88]);
  {
    const base = xf([0, -0.25, 1.16], [6 * D2R, 0, 0]);
    sm.add(roundBox(1.0, 0.55, 0.09, 0.035, 0.015), M.seatTan, new THREE.Matrix4().multiplyMatrices(base, xf([0, 0.275, 0])), { uv: 6 });
    for (const x of [-0.25, 0.25]) {
      sm.add(roundBox(0.22, 0.14, 0.07, 0.04, 0.02), M.seatTan, new THREE.Matrix4().multiplyMatrices(base, xf([x, 0.62, 0])), { uv: 6 });
    }
  }

  sm.build(group);
}

function buildGlass(ctx) {
  const { M, group, A } = ctx;
  const rect = (z0, z1, y0, y1) => {
    const g = new THREE.PlaneGeometry(z1 - z0, y1 - y0);
    g.rotateY(Math.PI / 2);
    g.translate(0.606, (y0 + y1) / 2, (z0 + z1) / 2);
    return g;
  };
  for (const sx of [1, -1]) {
    for (const [z0, z1, y0, y1] of [
      [-0.6, 0.3, 0.25, 0.78],
      [0.48, 1.08, 0.32, 0.7],
    ]) {
      const m = new THREE.Mesh(rect(z0, z1, y0, y1), M.sideGlass);
      m.scale.x = sx;
      m.renderOrder = 6;
      group.add(m);
    }
  }
  // rear window
  const rw = new THREE.Mesh(new THREE.PlaneGeometry(0.64, 0.5), M.sideGlass);
  rw.position.set(0, 0.45, 1.285);
  rw.renderOrder = 6;
  group.add(rw);

  // windshield: one curved piece between the posts
  const cols = 16;
  const rows = 8;
  const pos = [];
  const idx = [];
  const wpt = (u, v) => {
    const bulge = 1 - u * u;
    const z = -1.0 - 0.025 * bulge + (0.42 + (0.025 - 0.035) * bulge) * v;
    return [0.55 * u, 0.337 + 0.503 * v, z + 0.0];
  };
  for (let j = 0; j <= rows; j++) {
    for (let i = 0; i <= cols; i++) pos.push(...wpt((i / cols) * 2 - 1, j / rows));
  }
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const a = j * (cols + 1) + i;
      idx.push(a, a + 1, a + cols + 1, a + 1, a + cols + 2, a + cols + 1);
    }
  }
  const wg = new THREE.BufferGeometry();
  wg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  wg.setIndex(idx);
  wg.computeVertexNormals();
  const ws = new THREE.Mesh(wg, M.windshield);
  ws.renderOrder = 7;
  group.add(ws);

  // compass on a bracket at the top centre, outside-air thermometer probe
  const cm = new Merger();
  const [cx, cy, cz] = [0, 0.74, -0.66];
  const wsz = wpt(0, (cy - 0.337) / 0.503)[2];
  cm.box(M.black, 0.014, 0.05, wsz > cz ? 0.01 : cz - wsz + 0.01, [0, cy + 0.02, (cz + wsz) / 2 - 0.0]);
  cm.add(roundBox(0.08, 0.08, 0.02, 0.012, 0.004), M.bezel, xf([cx, cy, cz + 0.01]));
  cm.build(group);
  const compass = new THREE.Mesh(new THREE.PlaneGeometry(0.07, 0.07), faceMaterial(M, ctx.itex.compass, 0.12));
  compass.position.set(cx, cy, cz + 0.0205);
  compass.name = 'gauge-compass';
  group.add(compass);
  const oat = new Merger();
  const ox = -0.16;
  const oz = wpt(ox / 0.55, 0.87)[2];
  const oy = 0.337 + 0.503 * 0.87;
  oat.cyl(M.chrome, 0.003, 0.003, 0.14, [ox, oy, oz - 0.015], 'z', 6);
  oat.cyl(M.aluminium, 0.013, 0.013, 0.006, [ox, oy, oz + 0.052], 'z', 14);
  oat.build(group);
  A.windshield = ws;
}

// ----------------------------------------------------------------------------- public API

export function createCockpit(instruments) {
  const T = createTextures();
  const M = createMaterials(T);
  liftInterior(M);
  const ctx = {
    M,
    T,
    itex: instruments?.textures ?? {},
    group: new THREE.Group(),
    hotspots: [],
    hotMat: invisibleMaterial(),
    A: {},
  };
  const { group, A, hotspots } = ctx;
  group.name = 'cockpit';

  buildPanel(ctx);
  buildGlareshield(ctx);
  buildLowerPanel(ctx);
  buildPedestal(ctx);
  buildCabin(ctx);
  buildGlass(ctx);
  A.yokes = [buildYoke(ctx, -1, true), buildYoke(ctx, 1, false)];
  buildPedals(ctx);

  const ext = buildExterior(M);
  group.add(ext.root);
  const X = ext.parts;

  // flag shadow behaviour on the big static interior meshes
  group.traverse((o) => {
    if (o.isMesh && o.material === M.panel) o.receiveShadow = true;
  });

  const eyePosition = new THREE.Vector3(...EYE_POSITION);
  const lerpK = (dt, rate) => 1 - Math.exp(-dt * rate);
  let vibPhase = 0;
  let flapY = FLAP_Y[0];
  let brakePull = 0;
  let discSpin = 0;

  function update(controls = {}, state = {}, dt = 1 / 60) {
    const c = controls;
    const elevator = clamp(c.elevator ?? 0, -1, 1);
    const aileron = clamp(c.aileron ?? 0, -1, 1);
    const rudder = clamp(c.rudder ?? 0, -1, 1);
    const throttle = clamp(c.throttle ?? 0, 0, 1);
    const mixture = clamp(c.mixture ?? 0, 0, 1);
    const trim = clamp(c.elevatorTrim ?? 0, -1, 1);
    const brakes = clamp(c.brakes ?? 0, 0, 1);

    // yokes: pull (+elevator) moves toward the pilot, +aileron rolls clockwise as seen by the pilot
    for (const y of A.yokes) {
      y.position.z = YOKE_Z + elevator * 0.07;
      y.rotation.z = -aileron * (45 * D2R);
    }
    for (const p of A.pedals) {
      p.g.position.z = p.z0 - p.side * rudder * 0.05;
      p.brake.rotation.x = brakes * 0.28;
    }

    // plunger controls: pushed in (-0.85) is full, pulled out (-0.78) is idle / cut-off
    A.throttle.position.z = localZ(-0.78 - 0.07 * throttle, KNOB_Y);
    A.mixture.position.z = localZ(-0.78 - 0.07 * mixture, KNOB_Y);

    // flap lever follows the commanded detent
    const detent = clamp(Math.round(c.flaps ?? 0), 0, 3);
    flapY += (FLAP_Y[detent] - flapY) * lerpK(dt, 14);
    A.flapLever.position.y = flapY - PANEL_Y0;

    // parking brake handle
    brakePull += ((c.parkingBrake ? 1 : 0) - brakePull) * lerpK(dt, 10);
    A.parkingBrake.position.z = -0.85 + brakePull * 0.035;

    // trim wheel and indicator
    A.trimWheel.rotation.x = trim * 1.5;
    const iz = -0.62 + trim * 0.045;
    A.trimIndicator.position.set(0.075, pedestalY(iz) + 0.004, iz);

    // magneto key position
    const eng = state.engine ?? {};
    A.key.rotation.z = eng.starting ? -1.6 : eng.running ? -0.8 : 0;

    // control surfaces
    const flapRad = clamp(state.flapsDeg ?? 0, 0, 40) * D2R;
    for (const f of X.flaps) f.rotation.x = flapRad;
    X.aileronRight.rotation.x = -aileron * 20 * D2R;
    X.aileronLeft.rotation.x = aileron * 20 * D2R;
    for (const e of X.elevators) e.rotation.x = -elevator * 25 * D2R;
    X.rudder.rotation.y = -rudder * 25 * D2R;
    X.noseSteer.rotation.y = -rudder * 0.5;

    // propeller: real blades below 500 rpm, blurred disc above
    const rpm = eng.rpm ?? 0;
    if (rpm < 500) {
      X.blades.visible = true;
      X.disc.visible = false;
      X.blades.rotation.z -= (rpm * 2 * Math.PI * dt) / 60;
    } else {
      X.blades.visible = false;
      X.disc.visible = true;
      discSpin += dt * 3.2;
      X.disc.rotation.z = -discSpin;
      X.disc.material.opacity = 0.06 + 0.08 * clamp((rpm - 500) / 1900, 0, 1);
    }

    // engine vibration of the panel and glareshield (about 0.4 mm at idle, off when stopped)
    if (eng.running && rpm > 200) {
      vibPhase += dt * 2 * Math.PI * (rpm / 60);
      const amp = 0.0004 * clamp(rpm / 700, 0.3, 1);
      A.vib.position.set(Math.sin(vibPhase * 0.5) * amp * 0.5, Math.sin(vibPhase) * amp, Math.cos(vibPhase * 0.7) * amp * 0.5);
    } else {
      A.vib.position.set(0, 0, 0);
    }
  }

  return { group, eyePosition, hotspots, update };
}
