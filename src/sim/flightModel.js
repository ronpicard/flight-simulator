// Cessna 172SP flight model: 6-DOF rigid body, propeller/engine, gear contact.
// No DOM. Frames follow docs/architecture.md: world +X east, +Y up, -Z north;
// body -Z forward, +Y up, +X right. Aerodynamics are evaluated in standard aerospace body axes
// (x forward, y right, z down) and converted: x_aero = -Z3, y_aero = +X3, z_aero = -Y3.
import * as THREE from 'three';
import { FIELD_ELEVATION_FT, trueToMagnetic } from '../world/geo.js';
import { WEATHER } from './weather.js';

const G = 9.80665;
const KT = 1.943844; // m/s -> kt
const FT = 3.28084; // m -> ft
const RHO0 = 1.225;
const DEG = Math.PI / 180;
const TWO_PI = Math.PI * 2;

export const C172 = {
  mass: 1043, // kg
  inertia: { roll: 1285, pitch: 1825, yaw: 2667 }, // kg m^2
  wingArea: 16.2, // m^2
  span: 11.0, // m
  chord: 1.49, // m
  // Body-frame gear contact points [x, y, z] (three.js body axes, origin at the CG).
  gear: {
    mainLeft: [-1.2, -1.3, 0.35],
    mainRight: [1.2, -1.3, 0.35],
    nose: [0, -1.3, -1.55],
  },
  // KIAS
  vSpeeds: { vso: 40, vs1: 48, vr: 55, vx: 62, vy: 74, vfe: 85, vfe10: 110, vno: 129, vne: 163 },
  stallAlphaDeg: { clean: 15, flaps30: 12.5 },
  engine: { ratedHp: 180, ratedRpm: 2700, idleRpm: 700 },
  propDiameter: 1.905,
  fuel: { usablePerTankGal: 26.5, startPerTankGal: 24 },
};

// ---------------------------------------------------------------------------------------------
// Tables and small helpers
// ---------------------------------------------------------------------------------------------

const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);
const smooth = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const lerp = (a, b, t) => a + (b - a) * t;

function interp(table, x) {
  if (x <= table[0][0]) return table[0][1];
  for (let i = 1; i < table.length; i++) {
    if (x < table[i][0]) {
      const [x0, y0] = table[i - 1];
      const [x1, y1] = table[i];
      return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
    }
  }
  return table[table.length - 1][1];
}

// Flap detents 0/10/20/30 deg.
const FLAP_CL = [[0, 0], [10, 0.28], [20, 0.48], [30, 0.62]];
const FLAP_CD = [[0, 0], [10, 0.008], [20, 0.022], [30, 0.045]];
const CL_MAX = [[0, 1.62], [10, 1.78], [20, 1.94], [30, 2.12]];
const ALPHA_STALL_DEG = [[0, 15], [10, 14.2], [20, 13.4], [30, 12.5]];

// Propeller advance-ratio tables (fixed pitch, D = 1.905 m).
const PROP_CT = [
  [0, 0.105], [0.2, 0.0925], [0.4, 0.0765], [0.6, 0.0585], [0.72, 0.0415], [0.9, 0.0215],
  [1.05, 0.006], [1.2, -0.009], [1.4, -0.03], [1.7, -0.064], [2.2, -0.095], [3.0, -0.14],
];
const PROP_CP = [
  [0, 0.061], [0.2, 0.06], [0.4, 0.0565], [0.6, 0.0515], [0.72, 0.0478], [0.9, 0.039],
  [1.05, 0.031], [1.2, 0.022], [1.4, 0.005], [1.7, -0.02], [2.2, -0.06], [3.0, -0.12],
];
const J_MAX = 3.0;
const PROP_D = C172.propDiameter;
const PROP_INERTIA = 2.0; // kg m^2
const RATED_POWER_W = C172.engine.ratedHp * 745.7;
const Q_IND_MAX = 504; // N m, indicated torque at full manifold pressure, sea level

// Gear and strike points.
const V3 = (a) => new THREE.Vector3(a[0], a[1], a[2]);
const GEAR = [
  { id: 'mainL', p: V3(C172.gear.mainLeft), k: 60000, c: 3600, main: true },
  { id: 'mainR', p: V3(C172.gear.mainRight), k: 60000, c: 3600, main: true },
  { id: 'nose', p: V3(C172.gear.nose), k: 30000, c: 2400, preload: 800, nose: true },
];
const STRIKE = [
  { id: 'tipL', p: new THREE.Vector3(-5.5, 0.7, -0.1), k: 20000, c: 1000, tip: true },
  { id: 'tipR', p: new THREE.Vector3(5.5, 0.7, -0.1), k: 20000, c: 1000, tip: true },
  { id: 'tail', p: new THREE.Vector3(0, -0.35, 4.6), k: 40000, c: 2000, tail: true },
  { id: 'prop', p: new THREE.Vector3(0, -1.1, -2.0), k: 40000, c: 2000, prop: true },
];
// Body-frame points tested against buildings: wingtips, tail, propeller hub, cabin roof, main gear.
const BUILDING_PROBES = [
  ...STRIKE.filter((s) => s.id === 'tipL' || s.id === 'tipR' || s.id === 'tail').map((s) => s.p),
  new THREE.Vector3(0, 0, -2.3),
  new THREE.Vector3(0, 1.3, 0),
  ...GEAR.filter((g) => g.main).map((g) => g.p),
];
const BUILDING_MAX_ALT = 600; // m, above every building
const BOTTOM_DEPTH = 0.25; // m, gear stroke before bottoming
const MU_LAT = 0.6; // tyres skid sideways before the aircraft can tip over on its gear
const NOSE_LOAD_LIMIT = 22000; // N
const STEER_MAX = 10 * DEG;
// The nosewheel is linked to the pedals through springs and its tyre scrubs, so its steering
// authority fades as the aircraft speeds up: full at taxi speed (4 kt), 15 % from about 30 kt.
const STEER_FADE = { from: 2, to: 15, min: 0.15 }; // m/s, m/s, fraction kept
// Tyre scrub damps yaw on the takeoff and landing roll, so a small pedal input gives a small,
// steady turn instead of a swing that keeps building. Off at taxi speed so tight turns still work.
// k: N m of yaw torque per rad/s of yaw rate, per newton of load on the gear.
const GROUND_YAW_DAMP = { from: 5, to: 15, k: 2 }; // m/s, m/s, N m s/rad per N

const DEFAULT_ENV = {
  windFromTrueDeg: WEATHER.windFromTrueDeg,
  windSpeedKt: WEATHER.windSpeedKt,
  surfaceAt: () => 'paved',
  obstacleAt: null,
};

function resolveEnv(env) {
  if (!env) return DEFAULT_ENV;
  return {
    windFromTrueDeg: env.windFromTrueDeg ?? DEFAULT_ENV.windFromTrueDeg,
    windSpeedKt: env.windSpeedKt ?? DEFAULT_ENV.windSpeedKt,
    surfaceAt: typeof env.surfaceAt === 'function' ? env.surfaceAt : DEFAULT_ENV.surfaceAt,
    obstacleAt: typeof env.obstacleAt === 'function' ? env.obstacleAt : null,
  };
}

function density(altM) {
  const h = Math.max(altM, -300);
  return RHO0 * Math.pow(1 - 2.25577e-5 * h, 4.2559);
}

// Log wind profile: 50 % at 1 m, 100 % at 30 m above the ground.
function windFactor(h) {
  if (h <= 0) return 0;
  if (h < 1) return 0.5 * h;
  if (h >= 30) return 1;
  return 0.5 + (0.5 * Math.log(h)) / Math.log(30);
}

function windAt(env, h, out) {
  const spd = (env.windSpeedKt / KT) * windFactor(h);
  const to = (env.windFromTrueDeg + 180) * DEG;
  return out.set(Math.sin(to) * spd, 0, -Math.cos(to) * spd);
}

function stallAlphaRad(flapsDeg) {
  return interp(ALPHA_STALL_DEG, flapsDeg) * DEG;
}

// Wing lift coefficient with smooth stall (no elevator or pitch-rate terms).
function wingCL(alpha, flapsDeg) {
  const alphaS = stallAlphaRad(flapsDeg);
  const clMax = interp(CL_MAX, flapsDeg);
  const knee = 0.14;
  const dCLf = interp(FLAP_CL, flapsDeg);
  const cap = (x) => {
    const x0 = clMax - knee;
    return x < x0 ? x : x0 + knee * Math.tanh((x - x0) / knee);
  };
  const lin = (a) => 0.31 + dCLf + 5.143 * a;
  if (alpha >= alphaS) {
    const peak = cap(lin(alphaS));
    const post = peak * (0.75 + 0.25 * Math.exp(-(alpha - alphaS) / 0.045));
    const w = smooth(0.45, 0.6, alpha);
    return lerp(post, 2 * Math.sin(alpha) * Math.cos(alpha), w);
  }
  const x = lin(alpha);
  // Negative side soft limit at about -0.9.
  const neg = x > -0.9 + knee ? x : -0.9 + knee + knee * Math.tanh((x + 0.9 - knee) / knee);
  const capped = x > 0 ? cap(x) : neg;
  if (alpha < -0.26) {
    const w = smooth(-0.26, -0.5, alpha);
    return lerp(capped, 2 * Math.sin(alpha) * Math.cos(alpha), w);
  }
  return capped;
}

function wrapPi(a) {
  while (a > Math.PI) a -= TWO_PI;
  while (a < -Math.PI) a += TWO_PI;
  return a;
}

// ---------------------------------------------------------------------------------------------
// Scratch objects
// ---------------------------------------------------------------------------------------------

const qInv = new THREE.Quaternion();
const dq = new THREE.Quaternion();
const vWind = new THREE.Vector3();
const vAir = new THREE.Vector3();
const vBody = new THREE.Vector3();
const wWorld = new THREE.Vector3();
const fwd = new THREE.Vector3();
const rw = new THREE.Vector3();
const vp = new THREE.Vector3();
const fForce = new THREE.Vector3();
const fPoint = new THREE.Vector3();
const gearF = new THREE.Vector3();
const gearT = new THREE.Vector3();
const tmpT = new THREE.Vector3();
const probeW = new THREE.Vector3();
const forceW = new THREE.Vector3();
const forceB = new THREE.Vector3();
const torqueB = new THREE.Vector3();
const axis = new THREE.Vector3();

// ---------------------------------------------------------------------------------------------
// Air data
// ---------------------------------------------------------------------------------------------

function airData(state, env, a) {
  const q = state.quaternion;
  qInv.copy(q).invert();
  const rho = density(state.position.y + FIELD_ELEVATION_FT / FT);
  windAt(env, state.position.y, vWind);
  vAir.copy(state.velocity).sub(vWind);
  vBody.copy(vAir).applyQuaternion(qInv);
  const u = -vBody.z; // forward
  const v = vBody.x; // right
  const w = -vBody.y; // down
  const Va = Math.sqrt(u * u + v * v + w * w);
  a.rho = rho;
  a.sigma = rho / RHO0;
  a.u = u;
  a.v = v;
  a.w = w;
  a.Va = Va;
  a.qbar = 0.5 * rho * Va * Va;
  a.alpha = Va > 0.5 ? Math.atan2(w, u) : 0;
  a.beta = Va > 0.5 ? Math.asin(clamp(v / Va, -1, 1)) : 0;
  return a;
}

function newAir() {
  return { rho: RHO0, sigma: 1, u: 0, v: 0, w: 0, Va: 0, qbar: 0, alpha: 0, beta: 0 };
}

// ---------------------------------------------------------------------------------------------
// Controls
// ---------------------------------------------------------------------------------------------

function sanitize(controls) {
  const c = controls || {};
  return {
    elevator: clamp(+c.elevator || 0, -1, 1),
    aileron: clamp(+c.aileron || 0, -1, 1),
    rudder: clamp(+c.rudder || 0, -1, 1),
    throttle: clamp(+c.throttle || 0, 0, 1),
    mixture: c.mixture === undefined ? 1 : clamp(+c.mixture, 0, 1),
    flaps: clamp(Math.round(+c.flaps || 0), 0, 3),
    elevatorTrim: clamp(+c.elevatorTrim || 0, -1, 1),
    brakes: clamp(+c.brakes || 0, 0, 1),
    parkingBrake: !!c.parkingBrake,
  };
}

// ---------------------------------------------------------------------------------------------
// Engine and propeller
// ---------------------------------------------------------------------------------------------

function engineFriction(rpm) {
  return 18 + 0.0045 * rpm;
}

// Updates rpm, fuel flow and temperatures; returns thrust (N) and prop torque load (N m).
function engineStep(state, c, air, h, out) {
  const eng = state.engine;
  const sim = state._sim;
  const fuelTotal = state.fuel.leftGal + state.fuel.rightGal;

  if (c.mixture < 0.1 || fuelTotal <= 0) eng.running = false;
  if (eng.running) eng.starting = false;

  // Propeller aerodynamics with n_eff so a stopped prop still windmills in an airstream.
  let omega = (eng.rpm * TWO_PI) / 60;
  const n = omega / TWO_PI;
  const axial = Math.max(air.u, 0);
  const nEff = Math.max(n, axial / (J_MAX * PROP_D), 1e-6);
  const J = Math.min(axial / (nEff * PROP_D), J_MAX);
  const rho = air.rho;
  const thrust = rho * nEff * nEff * Math.pow(PROP_D, 4) * interp(PROP_CT, J);
  const qProp = (rho * nEff * nEff * Math.pow(PROP_D, 5) * interp(PROP_CP, J)) / TWO_PI;

  if (eng.starting) {
    sim.startT += h;
    const target = 230;
    eng.rpm += (target - eng.rpm) * Math.min(1, h / 0.25);
    if (sim.startT >= 1.2) {
      eng.starting = false;
      if (c.mixture > 0.3 && fuelTotal > 0) {
        eng.running = true;
        sim.catchT = 0;
      }
    }
    out.thrust = thrust;
    out.qProp = qProp;
    eng.fuelFlowGph = 0;
    return;
  }

  // Throttle -> manifold pressure fraction, density-corrected indicated torque.
  const thr = c.throttle;
  const map = 0.12 + 0.88 * (1 - Math.pow(1 - thr, 1.6));
  const rpm = eng.rpm;
  const shape = rpm < 2700 ? 1 : Math.max(0.2, 1 - (rpm - 2700) / 1000);
  const powerAvail = Math.max(0, (air.sigma - 0.12) / 0.88);
  const mixPower = smooth(0.1, 0.5, c.mixture);
  let qInd = 0;
  if (eng.running) {
    sim.catchT += h;
    const boost = 1 + 1.2 * Math.exp(-sim.catchT / 1.2);
    qInd = Q_IND_MAX * map * shape * powerAvail * mixPower * boost;
  }
  const qFric = engineFriction(rpm);
  const dOmega = ((qInd - qProp - (omega > 0 ? qFric : 0)) / PROP_INERTIA) * h;
  omega = Math.max(0, omega + dOmega);
  eng.rpm = (omega * 60) / TWO_PI;

  // Power, fuel flow
  const pShaft = eng.running ? Math.max(0, qInd - qFric) * omega : 0;
  const pf = pShaft / RATED_POWER_W;
  if (eng.running) {
    const mixF = 0.45 + 0.55 * Math.min(1, c.mixture / 0.8);
    eng.fuelFlowGph = (1.85 + 10.9 * pf) * mixF;
    const burn = (eng.fuelFlowGph / 3600) * h * 0.5;
    state.fuel.leftGal = Math.max(0, state.fuel.leftGal - burn);
    state.fuel.rightGal = Math.max(0, state.fuel.rightGal - burn);
  } else {
    eng.fuelFlowGph = 0;
  }

  // Temperatures and pressures
  const k = (tau) => 1 - Math.exp(-h / tau);
  const oilTarget = eng.running ? 165 + 45 * pf : 70;
  eng.oilTempF += (oilTarget - eng.oilTempF) * k(eng.running ? 60 : 600);
  const r = eng.rpm;
  const oilP = r < 30 ? 0 : r < 700 ? (25 * r) / 700 : 25 + ((r - 700) * 50) / 1700;
  eng.oilPressPsi += (oilP - eng.oilPressPsi) * k(0.5);
  const egtTarget = eng.running ? 900 + 600 * pf + 80 * (1 - Math.min(1, c.mixture)) : 80;
  eng.egtF += (egtTarget - eng.egtF) * k(eng.running ? 4 : 60);
  const chtTarget = eng.running ? 240 + 140 * pf : 80;
  eng.cht += (chtTarget - eng.cht) * k(eng.running ? 30 : 200);

  out.thrust = thrust;
  out.qProp = qProp;
}

export function requestEngineStart(state) {
  state.engine.starting = true;
  state._sim.startT = 0;
}

export function requestEngineStop(state) {
  state.engine.running = false;
  state.engine.starting = false;
}

// ---------------------------------------------------------------------------------------------
// Aerodynamics: returns body-frame force and moment (three.js axes) in forceB / torqueB
// ---------------------------------------------------------------------------------------------

function aerodynamics(state, c, air, thrust, qProp, h) {
  const sim = state._sim;
  const S = C172.wingArea;
  const b = C172.span;
  const cbar = C172.chord;
  const w = state.angularVelocity;
  const p = -w.z;
  const qr = w.x;
  const r = -w.y;
  const Va = air.Va;
  const Vg = Math.max(Va, 5);
  const ph = (p * b) / (2 * Vg);
  const qh = (qr * cbar) / (2 * Vg);
  const rh = (r * b) / (2 * Vg);
  const alpha = air.alpha;
  const beta = air.beta;

  const rawAd = wrapPi(alpha - sim.alphaPrev) / h;
  sim.alphaPrev = alpha;
  sim.alphaDot += (clamp(rawAd, -4, 4) - sim.alphaDot) * (1 - Math.exp(-h / 0.04));
  const adh = (sim.alphaDot * cbar) / (2 * Vg);

  // Control deflections (radians, JSBSim sign convention).
  const stick = c.elevator;
  const de = -(stick >= 0 ? stick * 28 : stick * 25) * DEG; // + = trailing edge down
  // + = roll right. Effective travel is 80 % of the real 20 deg, which rolled the aircraft faster than a 172.
  const da = c.aileron * 20 * 0.8 * DEG;
  // + = nose left (JSBSim). Effective travel is 60 % of the real 16 deg: JSBSim's rudder power made
  // small pedal inputs yaw and roll the aircraft too hard.
  const dr = -c.rudder * 16 * 0.6 * DEG;
  const flapsDeg = state.flapsDeg;
  const alphaS = stallAlphaRad(flapsDeg);

  // Prop-wash dynamic pressure over the tail.
  const area = (Math.PI * PROP_D * PROP_D) / 4;
  const tPos = Math.max(thrust, 0);
  const vTail2 = Va * Va + (0.25 * 2 * tPos) / (air.rho * area);
  const qt = 0.5 * air.rho * vTail2;

  const CLw = wingCL(alpha, flapsDeg);
  const CL = CLw + 0.43 * de + 3.9 * qh;
  const sDepth = smooth(alphaS - 1.5 * DEG, alphaS + 3.5 * DEG, alpha);
  const wps = smooth(alphaS + 2 * DEG, 40 * DEG, Math.abs(alpha));
  const sinA = Math.sin(alpha);
  const CD =
    0.031 +
    0.0568 * CL * CL +
    interp(FLAP_CD, flapsDeg) +
    0.07 * Math.min(Math.abs(beta), 0.5) +
    1.2 * sinA * sinA * wps;
  const CY = -0.393 * beta;

  const qS = air.qbar * S;
  const qtS = qt * S;
  const lift = qS * CL;
  const drag = qS * CD;
  const side = qS * CY + qtS * 0.187 * dr;
  const cosA = Math.cos(alpha);
  const Xa = -drag * cosA + lift * sinA + thrust;
  const Za = -drag * sinA - lift * cosA;
  const Ya = side;

  // Moments (aero axes).
  const fade = smooth(2, 10, Va);
  const asym = Math.tanh(12 * rh + 0.15) * 0.7 + 0.3 * Math.tanh(-6 * beta);
  const Cl =
    -0.0923 * beta -
    0.484 * ph +
    (0.0798 + 0.1 * CL) * rh +
    0.229 * da +
    0.12 * sDepth * asym;
  const alphaM = 0.6 * Math.tanh(alpha / 0.6);
  const Cm =
    -0.015 -
    1.8 * alphaM -
    12.4 * qh -
    7.27 * adh -
    (0.02 * flapsDeg) / 10 -
    0.07 * sDepth + // stall pitch break
    0.207 * c.elevatorTrim;
  const Cn = 0.0587 * beta - 0.0278 * ph - 0.0937 * rh - 0.0216 * da;

  let Lr = fade * qS * b * Cl + qtS * b * 0.0147 * dr;
  const Mp = fade * qS * cbar * Cm + qtS * cbar * (-1.28 * de);
  let Nr = fade * qS * b * Cn + qtS * b * (-0.0645 * dr);

  // Torque reaction (left roll), slipstream swirl and P-factor (left yaw).
  // These fade out with airspeed: they are a low-speed, high-power tendency.
  const lowSpeed = 1 - 0.85 * smooth(30, 65, Va);
  const qLoad = Math.max(qProp, 0);
  Lr -= 0.45 * qLoad * lowSpeed;
  Nr -= (0.3 * qLoad + tPos * 0.8 * Math.sin(clamp(alpha, 0, 0.35))) * lowSpeed;

  // Aero -> three.js body axes.
  forceB.set(Ya, -Za, -Xa);
  torqueB.set(Mp, -Nr, -Lr);
  sim.gAero = forceB.y / (C172.mass * G);
}

// ---------------------------------------------------------------------------------------------
// Ground contact
// ---------------------------------------------------------------------------------------------

function bodyRoll(q) {
  rw.set(1, 0, 0).applyQuaternion(q);
  const ry = rw.y;
  rw.set(0, 1, 0).applyQuaternion(q);
  return Math.atan2(-ry, rw.y);
}

// Accumulates world force gearF and world torque about the CG gearT. Fills info.
function gearForces(state, c, env, info) {
  const q = state.quaternion;
  const P = state.position;
  const V = state.velocity;
  wWorld.copy(state.angularVelocity).applyQuaternion(q);
  fwd.set(0, 0, -1).applyQuaternion(q);
  const hl = Math.hypot(fwd.x, fwd.z);
  let fx;
  let fz;
  if (hl < 0.2) {
    fx = 0;
    fz = -1;
  } else {
    fx = fwd.x / hl;
    fz = fwd.z / hl;
  }
  const rx = -fz;
  const rz = fx;
  gearF.set(0, 0, 0);
  gearT.set(0, 0, 0);
  info.contacts = 0;
  info.gearContacts = 0;
  info.maxSink = 0;
  info.water = false;
  info.tip = false;
  info.prop = false;
  info.noseN = 0;
  info.gs = Math.hypot(V.x, V.z);
  const brake = c.parkingBrake ? 1 : c.brakes;
  const steer = c.rudder * STEER_MAX * lerp(1, STEER_FADE.min, smooth(STEER_FADE.from, STEER_FADE.to, info.gs));

  let gearLoad = 0;
  const points = GEAR.concat(STRIKE);
  for (let i = 0; i < points.length; i++) {
    const g = points[i];
    rw.copy(g.p).applyQuaternion(q);
    const y = P.y + rw.y;
    if (y >= 0) continue;
    const depth = -y;
    vp.crossVectors(wWorld, rw).add(V);
    info.contacts++;
    info.maxSink = Math.max(info.maxSink, -vp.y);
    const sink = -vp.y;
    let N = g.k * depth + (depth > BOTTOM_DEPTH ? 3 * g.k * (depth - BOTTOM_DEPTH) : 0);
    N += (sink > 0 ? g.c : g.c * 0.5) * sink;
    // Strut preload (gives the slightly nose-high static attitude of the real aircraft).
    if (g.preload) N += g.preload * Math.min(1, depth / 0.01);
    if (N < 0) N = 0;

    const surf = env.surfaceAt(P.x + rw.x, P.z + rw.z);
    if (surf === 'water') info.water = true;

    fForce.set(0, N, 0);
    if (g.main || g.nose) {
      info.gearContacts++;
      gearLoad += N;
      if (g.nose) info.noseN = N;
      let fwx = fx;
      let fwz = fz;
      let lwx = rx;
      let lwz = rz;
      if (g.nose) {
        const s = Math.sin(steer);
        const cs = Math.cos(steer);
        fwx = fx * cs + rx * s;
        fwz = fz * cs + rz * s;
        lwx = rx * cs - fx * s;
        lwz = rz * cs - fz * s;
      }
      const vlong = vp.x * fwx + vp.z * fwz;
      const vlat = vp.x * lwx + vp.z * lwz;
      const muL = (surf === 'grass' ? 0.06 : 0.02) + (g.main ? 0.6 * brake : 0);
      let Fl = -muL * N * Math.tanh(vlong / 0.25);
      let Ft = -MU_LAT * N * Math.tanh(vlat / 0.35);
      const mag = Math.hypot(Fl, Ft);
      const maxF = Math.max(0.9, muL) * N;
      if (mag > maxF) {
        Fl *= maxF / mag;
        Ft *= maxF / mag;
      }
      fForce.x += Fl * fwx + Ft * lwx;
      fForce.z += Fl * fwz + Ft * lwz;
    } else {
      if (g.tip) info.tip = true;
      if (g.prop) info.prop = true;
      const vh = Math.hypot(vp.x, vp.z);
      if (vh > 1e-6) {
        const f = -0.5 * N * Math.tanh(vh / 0.3);
        fForce.x += (f * vp.x) / vh;
        fForce.z += (f * vp.z) / vh;
      }
    }
    gearF.add(fForce);
    fPoint.copy(rw);
    gearT.add(tmpT.crossVectors(fPoint, fForce));
  }
  gearT.y -= GROUND_YAW_DAMP.k * gearLoad * wWorld.y * smooth(GROUND_YAW_DAMP.from, GROUND_YAW_DAMP.to, info.gs);
}

// True when any probe point of the airframe is inside a building.
function hitsBuilding(state, env) {
  if (!env.obstacleAt || state.position.y > BUILDING_MAX_ALT) return false;
  const P = state.position;
  for (const p of BUILDING_PROBES) {
    probeW.copy(p).applyQuaternion(state.quaternion).add(P);
    if (env.obstacleAt(probeW.x, probeW.y, probeW.z)) return true;
  }
  return false;
}

function crash(state, reason) {
  if (state.crashed) return;
  state.crashed = true;
  state.crashReason = reason;
  state.velocity.set(0, 0, 0);
  state.angularVelocity.set(0, 0, 0);
  state.engine.running = false;
  state.engine.starting = false;
  state.engine.rpm = 0;
  state.engine.fuelFlowGph = 0;
}

// ---------------------------------------------------------------------------------------------
// Time step
// ---------------------------------------------------------------------------------------------

function substep(state, c, env, h, info) {
  const sim = state._sim;
  const P = state.position;
  const V = state.velocity;
  const w = state.angularVelocity;
  const q = state.quaternion;
  const air = airData(state, env, sim.air);

  const eo = sim.engOut;
  engineStep(state, c, air, h, eo);
  aerodynamics(state, c, air, eo.thrust, eo.qProp, h);
  gearForces(state, c, env, info);

  // Overstress
  if (sim.gAero > 6.5) sim.gTimer += h;
  else sim.gTimer = 0;

  // Total non-gravity force in the world frame, then filtered specific force in the body frame.
  forceW.copy(forceB).applyQuaternion(q).add(gearF);
  qInv.copy(q).invert();
  tmpT.copy(forceW).applyQuaternion(qInv).multiplyScalar(1 / (C172.mass * G));
  const kf = 1 - Math.exp(-h / 0.05);
  sim.sf.lerp(tmpT, kf);

  // Crash conditions
  const touching = info.contacts > 0;
  const roll = touching ? bodyRoll(q) : 0;
  if (touching && !sim.wasTouching && info.maxSink > 4.5) crash(state, 'Hard landing');
  else if (hitsBuilding(state, env)) crash(state, 'Hit a building');
  else if (info.water) crash(state, 'Ditched in the water');
  else if (info.prop || info.noseN > NOSE_LOAD_LIMIT) crash(state, 'Prop strike');
  else if (info.tip && info.gs > 5) crash(state, 'Wing strike');
  else if (touching && Math.abs(roll) > 25 * DEG) crash(state, 'Wing strike');
  else if (sim.gTimer > 0.35) crash(state, 'Overstress (6.5 G sustained)');
  else if (P.y < 0.35) crash(state, 'Hard landing');
  sim.wasTouching = touching;
  state.onGround = info.gearContacts > 0;
  if (state.crashed) return;

  if (sim.asleep) {
    V.set(0, 0, 0);
    w.set(0, 0, 0);
    return;
  }

  // Rigid-body integration
  forceW.add(tmpT.set(0, -C172.mass * G, 0));
  // forceW already holds aero + thrust + gear; add gravity above.
  V.addScaledVector(forceW, h / C172.mass);
  torqueB.add(tmpT.copy(gearT).applyQuaternion(qInv));
  const Ix = C172.inertia.pitch;
  const Iy = C172.inertia.yaw;
  const Iz = C172.inertia.roll;
  const wx = w.x;
  const wy = w.y;
  const wz = w.z;
  w.x += ((torqueB.x - (Iz - Iy) * wy * wz) / Ix) * h;
  w.y += ((torqueB.y - (Ix - Iz) * wz * wx) / Iy) * h;
  w.z += ((torqueB.z - (Iy - Ix) * wx * wy) / Iz) * h;
  P.addScaledVector(V, h);
  const wl = w.length();
  if (wl > 1e-9) {
    axis.copy(w).multiplyScalar(1 / wl);
    dq.setFromAxisAngle(axis, wl * h);
    q.multiply(dq).normalize();
  }
}

function updateFlaps(state, c, dt) {
  const target = c.flaps * 10;
  const step = 2 * dt;
  const d = target - state.flapsDeg;
  state.flapsDeg = Math.abs(d) <= step ? target : state.flapsDeg + Math.sign(d) * step;
}

export function stepAircraft(state, controls, dt, env) {
  if (state.crashed) return;
  const e = resolveEnv(env);
  const c = sanitize(controls);
  const sim = state._sim;
  dt = clamp(dt, 1e-4, 0.1);
  updateFlaps(state, c, dt);

  const brake = c.parkingBrake || c.brakes > 0.8;
  const slow = state.velocity.lengthSq() < 0.0225 && state.angularVelocity.lengthSq() < 0.0004;
  // Sleep only after being slow and braked for a full second, so the gear has finished rocking.
  sim.slowT = state.onGround && brake && c.throttle < 0.6 && (slow || sim.asleep) ? sim.slowT + dt : 0;
  sim.asleep = sim.slowT > 1;

  const n = Math.max(1, Math.ceil(dt * 360 - 1e-6));
  const h = dt / n;
  for (let i = 0; i < n; i++) {
    substep(state, c, e, h, sim.info);
    if (state.crashed) break;
  }
  refreshOut(state, e, c, dt);
}

// ---------------------------------------------------------------------------------------------
// Derived outputs
// ---------------------------------------------------------------------------------------------

function refreshOut(state, env, c, dt) {
  const sim = state._sim;
  const out = state.out;
  const eng = state.engine;
  const q = state.quaternion;
  const air = airData(state, env, sim.air);
  const V = state.velocity;

  const alphaDeg = air.alpha / DEG;
  let ias = Math.sqrt((2 * air.qbar) / RHO0) * KT;
  ias *= 1 - 0.07 * smooth(6, 15, alphaDeg); // static position error at high alpha
  out.iasKt = ias;
  out.tasKt = air.Va * KT;
  out.groundSpeedKt = Math.hypot(V.x, V.z) * KT;
  out.altitudeFt = state.position.y * FT + FIELD_ELEVATION_FT;

  let lowest = Infinity;
  for (let i = 0; i < GEAR.length; i++) {
    rw.copy(GEAR[i].p).applyQuaternion(q);
    lowest = Math.min(lowest, state.position.y + rw.y);
  }
  out.aglFt = Math.max(0, lowest) * FT;
  out.verticalSpeedFpm = V.y * FT * 60;

  fwd.set(0, 0, -1).applyQuaternion(q);
  out.pitchDeg = Math.asin(clamp(fwd.y, -1, 1)) / DEG;
  out.rollDeg = bodyRoll(q) / DEG;
  let hdg = Math.atan2(fwd.x, -fwd.z) / DEG;
  hdg = ((hdg % 360) + 360) % 360;
  out.headingTrueDeg = hdg;
  out.headingMagDeg = trueToMagnetic(hdg);
  const gs = Math.hypot(V.x, V.z);
  if (gs > 0.5) {
    out.trackTrueDeg = ((((Math.atan2(V.x, -V.z) / DEG) % 360) + 360) % 360);
  } else {
    out.trackTrueDeg = hdg;
  }
  wWorld.copy(state.angularVelocity).applyQuaternion(q);
  out.turnRateDps = -wWorld.y / DEG;
  out.slip = clamp(-sim.sf.x / 0.2, -1, 1);
  out.aoaDeg = air.Va < 5 ? 0 : alphaDeg;
  out.gLoad = sim.sf.y;
  out.stallWarning =
    ias > 5 && alphaDeg > stallAlphaRad(state.flapsDeg) / DEG - 3 && alphaDeg < 90;

  // Electrical and vacuum
  const rpm = eng.rpm;
  const ampTarget = rpm > 1000 ? 8 : rpm > 600 ? -3 + ((rpm - 600) / 400) * 3 : -4;
  const kk = dt > 0 ? 1 - Math.exp(-dt / 0.3) : 1;
  out.ammeterA = (out.ammeterA ?? ampTarget) + (ampTarget - (out.ammeterA ?? ampTarget)) * kk;
  const vacTarget =
    rpm >= 1200 ? 4.8 + (0.7 * (Math.min(rpm, 2700) - 1200)) / 1500 : (5.0 * (rpm / 1200) ** 2);
  out.vacuumInHg = (out.vacuumInHg ?? vacTarget) + (vacTarget - (out.vacuumInHg ?? vacTarget)) * kk;
}

// ---------------------------------------------------------------------------------------------
// State creation
// ---------------------------------------------------------------------------------------------

function headingQuaternion(headingTrueDeg, pitchDeg = 0) {
  const qy = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -headingTrueDeg * DEG);
  const qp = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), pitchDeg * DEG);
  return qy.multiply(qp);
}

// Settles the gear springs under gravity (vertical and pitch only, lightly damped) so the aircraft
// starts at static equilibrium on its gear.
function settleOnGear(state) {
  const info = state._sim.info;
  const c = sanitize({ brakes: 1, parkingBrake: true });
  const h = 1 / 240;
  const V = state.velocity;
  const w = state.angularVelocity;
  for (let i = 0; i < 960; i++) {
    gearForces(state, c, DEFAULT_ENV, info);
    qInv.copy(state.quaternion).invert();
    tmpT.copy(gearT).applyQuaternion(qInv);
    V.y += ((gearF.y - C172.mass * G) / C172.mass) * h;
    w.x += (tmpT.x / C172.inertia.pitch) * h;
    V.y *= 0.998;
    w.x *= 0.998;
    state.position.y += V.y * h;
    dq.setFromAxisAngle(axis.set(1, 0, 0), w.x * h);
    state.quaternion.multiply(dq).normalize();
  }
  V.set(0, 0, 0);
  w.set(0, 0, 0);
}

export function createAircraftState({
  x = 0,
  z = 0,
  headingTrueDeg = 0,
  onGround = true,
  engineRunning = true,
} = {}) {
  const state = {
    position: new THREE.Vector3(x, 1.3, z),
    velocity: new THREE.Vector3(),
    quaternion: headingQuaternion(headingTrueDeg),
    angularVelocity: new THREE.Vector3(),
    engine: {
      running: !!engineRunning,
      starting: false,
      rpm: 0,
      fuelFlowGph: 0,
      oilTempF: 180,
      oilPressPsi: 0,
      egtF: 80,
      cht: 200,
    },
    fuel: { leftGal: C172.fuel.startPerTankGal, rightGal: C172.fuel.startPerTankGal },
    flapsDeg: 0,
    onGround: !!onGround,
    crashed: false,
    crashReason: null,
    out: {},
    _sim: {
      air: newAir(),
      engOut: { thrust: 0, qProp: 0 },
      info: {},
      sf: new THREE.Vector3(0, 1, 0),
      alphaPrev: 0,
      alphaDot: 0,
      gAero: 1,
      gTimer: 0,
      startT: 0,
      catchT: 10,
      wasTouching: !!onGround,
      asleep: false,
      slowT: 0,
    },
  };
  const eng = state.engine;

  if (onGround) {
    settleOnGear(state);
    if (engineRunning) {
      eng.rpm = 690;
      eng.oilPressPsi = 24;
      eng.egtF = 950;
      eng.cht = 260;
      eng.fuelFlowGph = 2.4;
    }
    state.onGround = true;
  } else {
    const alt = (1000 - FIELD_ELEVATION_FT) / FT;
    state.position.set(x, alt, z);
    state.quaternion = headingQuaternion(headingTrueDeg, 2);
    const speed = 90 / KT;
    fwd.set(0, 0, -1).applyQuaternion(headingQuaternion(headingTrueDeg, 0));
    state.velocity.copy(fwd).multiplyScalar(speed);
    state.onGround = false;
    state._sim.wasTouching = false;
    eng.rpm = engineRunning ? 2200 : 900;
    if (engineRunning) {
      eng.oilPressPsi = 65;
      eng.egtF = 1250;
      eng.cht = 330;
      eng.fuelFlowGph = 8;
    }
  }
  const a = airData(state, DEFAULT_ENV, state._sim.air);
  state._sim.alphaPrev = a.alpha;
  state.out.ammeterA = engineRunning ? 8 : -4;
  state.out.vacuumInHg = engineRunning ? 5 : 0;
  refreshOut(state, DEFAULT_ENV, sanitize({}), 0);
  return state;
}
