// Boots the renderer, loads data, builds the world and runs the fixed-step loop.
// Wires every module together; see docs/architecture.md for the module contracts.
import * as THREE from 'three';

import { createAircraftState, stepAircraft, requestEngineStart, requestEngineStop } from './sim/flightModel.js';
import { WEATHER } from './sim/weather.js';
import { createSky } from './world/sky.js';
import { createTerrain } from './world/terrain.js';
import { createAirport } from './world/airport.js';
import { createObstacles } from './world/obstacles.js';
import { createTraffic } from './world/traffic.js';
import { createBuildingsAsync } from './world/buildings.js';
import { createLandmarks } from './world/landmarks.js';
import { Instruments } from './cockpit/instruments.js';
import { createCockpit } from './cockpit/cockpit.js';
import { createAudio } from './audio/audioEngine.js';
import { createAtc } from './audio/atc.js';
import { createAvionics } from './audio/atcScript.js';
import { createControls, viewFov } from './input/controls.js';
import { createHud } from './ui/hud.js';

const DEG = Math.PI / 180;
const PHYSICS_DT = 1 / 120;
const MAX_FRAME_DT = 0.1;
const MAX_SUBSTEPS = 12;
const MIN_PIXEL_RATIO = 0.75;
const RATIO_STEP = 0.25;
const SLOW_FRAME_MS = 24;
const FAST_FRAME_MS = 12;
const SLOW_HOLD_S = 3;
const FAST_HOLD_S = 5;

const BASE = import.meta.env.BASE_URL;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

const isTouch = new URLSearchParams(location.search).has('touch') || window.matchMedia?.('(pointer: coarse)').matches === true;

const canvas = document.getElementById('scene');
const hud = createHud(document.getElementById('ui'), { isTouch });

// Graphics quality is read once at load (the splash selector persists its value for the next load); the scenery is
// built for that quality while the splash is up. Changing it afterwards takes effect on reload.
function resolveQuality() {
  const q = hud.getQuality();
  return q === 'auto' ? (isTouch ? 'low' : 'high') : q;
}
const quality = resolveQuality();
const low = quality === 'low';

// ---------------------------------------------------------------------------------------------
// Data loading
// ---------------------------------------------------------------------------------------------

async function loadJson(name) {
  const url = `${BASE}data/${name}`;
  let res;
  try {
    res = await fetch(url);
  } catch (err) {
    throw new Error(`Could not load data/${name} (${err.message}). Check your connection and reload.`, { cause: err });
  }
  if (!res.ok) throw new Error(`Could not load data/${name}: HTTP ${res.status}. Run "npm run data" or reload.`);
  try {
    return await res.json();
  } catch (err) {
    throw new Error(`data/${name} is not valid JSON (${err.message}).`, { cause: err });
  }
}

async function loadImage(name) {
  const img = new Image();
  img.src = `${BASE}data/${name}`;
  try {
    await img.decode();
  } catch (err) {
    throw new Error(`Could not load data/${name} (${err?.message ?? 'decode failed'}).`, { cause: err });
  }
  return img;
}

function ringCentroid(ring) {
  let x = 0;
  let z = 0;
  for (const p of ring) {
    x += p[0];
    z += p[1];
  }
  return { x: x / ring.length, z: z / ring.length };
}

// ---------------------------------------------------------------------------------------------
// Renderer, scene, camera
// ---------------------------------------------------------------------------------------------

const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: quality === 'high',
  logarithmicDepthBuffer: true,
  powerPreference: 'high-performance',
});
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.7;
renderer.outputColorSpace = THREE.SRGBColorSpace;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(70, 1, 0.05, 200000);

let ratioCap = Math.min(window.devicePixelRatio || 1, low ? 1.25 : 2);
let pixelRatio = ratioCap;
let ratioCeiling = ratioCap;

function resize() {
  const vv = window.visualViewport;
  const w = Math.max(1, Math.round(vv?.width ?? window.innerWidth));
  const h = Math.max(1, Math.round(vv?.height ?? window.innerHeight));
  renderer.setPixelRatio(pixelRatio);
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);
window.addEventListener('orientationchange', () => setTimeout(resize, 150));
window.visualViewport?.addEventListener('resize', resize);
resize();

// ---------------------------------------------------------------------------------------------
// Game objects (filled by boot)
// ---------------------------------------------------------------------------------------------

const avionics = createAvionics();
const audio = createAudio();
const atc = createAtc(audio, avionics);
atc.onCaption((c) => hud.showCaption(c));
hud.setAvionics(avionics);

const aircraft = new THREE.Group();
aircraft.name = 'aircraft';
const head = new THREE.Object3D();
head.rotation.order = 'YXZ';
aircraft.add(head);

let controlsApi = null;
let controls = null;
let look = null;
let state = null;
let startPosition = null;
let terrain = null;
let airport = null;
let sky = null;
let buildings = null;
let traffic = null;
let instruments = null;
let cockpit = null;
const hotspotByObject = new Map();

let started = false;
let paused = false;
let muted = false;
let crashShown = false;
let simTime = 0;

function freshState() {
  return createAircraftState({
    x: startPosition.x,
    z: startPosition.z,
    headingTrueDeg: startPosition.headingTrueDeg,
    onGround: true,
    engineRunning: true,
  });
}

// Mixture setting last announced by a toast, and when the knob last moved (announceMixture).
let mixtureShown = 1;
let mixtureLast = 1;
let mixtureMovedAt = 0;

function resetControls() {
  Object.assign(controls, {
    elevator: 0,
    aileron: 0,
    rudder: 0,
    throttle: 0,
    mixture: 1,
    flaps: 0,
    elevatorTrim: 0.15,
    brakes: 0,
    parkingBrake: true,
  });
  mixtureShown = mixtureLast = controls.mixture;
}

function restart() {
  state = freshState();
  resetControls();
  controlsApi.resetView();
  crashShown = false;
  hud.hideCrash();
}

// ---------------------------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------------------------

function setPaused(v) {
  if (v === paused) return;
  paused = v;
  hud.setPaused(paused);
  const ctx = audio.ctx;
  if (ctx) (paused ? ctx.suspend() : ctx.resume()).catch(() => {});
}

function togglePause() {
  if (!started || crashShown) return;
  setPaused(!paused);
}

function toggleEngine() {
  if (state.engine.running || state.engine.starting) {
    controls.mixture = mixtureShown = 0;
    requestEngineStop(state);
    hud.toast('Engine shut down');
  } else {
    controls.mixture = mixtureShown = 1;
    requestEngineStart(state);
    hud.toast('Engine starting…');
  }
}

function mixtureLabel(m) {
  if (m >= 0.995) return 'Mixture full rich';
  if (m <= 0.005) return 'Mixture idle cut-off';
  return `Mixture ${Math.round(m * 100)} %`;
}

function toggleMixture() {
  controls.mixture = controls.mixture > 0.5 ? 0 : 1;
  mixtureShown = controls.mixture;
  hud.toast(mixtureLabel(controls.mixture));
}

// Leaning or enriching gradually: announce the setting once the knob stops moving.
function announceMixture(nowMs) {
  if (controls.mixture !== mixtureLast) {
    mixtureLast = controls.mixture;
    mixtureMovedAt = nowMs;
  }
  if (controls.mixture === mixtureShown || nowMs - mixtureMovedAt < 350) return;
  mixtureShown = controls.mixture;
  hud.toast(mixtureLabel(controls.mixture), 1600);
}

function swapRadio(radio) {
  [radio.active, radio.standby] = [radio.standby, radio.active];
}

function setKollsman(delta) {
  avionics.kollsmanInHg = Math.round(clamp(avionics.kollsmanInHg + delta, 28, 31) * 100) / 100;
}

function runHotspot(action) {
  switch (action) {
    case 'flaps-up':
    case 'flaps-down':
    case 'parking-brake':
      controlsApi.trigger(action); // applied internally; the 'on' handlers below play the click
      return;
    case 'engine-toggle':
      toggleEngine();
      break;
    case 'com1-swap':
      swapRadio(avionics.com1);
      break;
    case 'nav1-swap':
      swapRadio(avionics.nav1);
      break;
    case 'kollsman-up':
      setKollsman(0.01);
      break;
    case 'kollsman-down':
      setKollsman(-0.01);
      break;
    case 'atc-menu':
      hud.toggleAtc();
      break;
    default:
      return;
  }
  audio.click();
}

const raycaster = new THREE.Raycaster();
function onPointerClick({ x, y }) {
  if (!started || paused || hud.isModalOpen()) return;
  camera.updateMatrixWorld();
  raycaster.setFromCamera({ x, y }, camera);
  const hits = raycaster.intersectObjects([...hotspotByObject.keys()], true);
  for (const hit of hits) {
    for (let o = hit.object; o; o = o.parent) {
      const action = hotspotByObject.get(o);
      if (action) {
        runHotspot(action);
        return;
      }
    }
  }
}

function wireInput() {
  for (const a of ['flaps-up', 'flaps-down', 'trim-up', 'trim-down', 'parking-brake', 'mixture-lean', 'mixture-rich']) {
    controlsApi.on(a, () => audio.click());
  }
  controlsApi.on('engine-toggle', () => {
    toggleEngine();
    audio.click();
  });
  controlsApi.on('mixture-toggle', () => {
    toggleMixture();
    audio.click();
  });
  controlsApi.on('pause', togglePause);
  controlsApi.on('pointer-click', onPointerClick);

  hud.on('pause', togglePause);
  hud.on('mute', () => {
    muted = !muted;
    audio.setMuted(muted);
    hud.setMuted(muted);
  });
  hud.on('com1-swap', () => swapRadio(avionics.com1));
  hud.on('com1-standby', (freq) => {
    if (Number.isFinite(freq)) avionics.com1.standby = freq;
  });
  hud.on('view-reset', () => controlsApi.resetView());
  hud.on('radio-power', () => {
    avionics.radioOn = !avionics.radioOn;
    lastCallCheck = -Infinity; // refresh the call list now, even while paused
    syncAtcCalls(performance.now());
    audio.click();
    hud.toast(avionics.radioOn ? 'Radio on' : 'Radio off');
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden && started && !crashShown) setPaused(true);
  });
}

// ---------------------------------------------------------------------------------------------
// Per-frame helpers
// ---------------------------------------------------------------------------------------------

const worldPos = new THREE.Vector3();
const worldQuat = new THREE.Quaternion();
const worldScale = new THREE.Vector3();
let vibPhase = 0;
let gSmooth = 1;

// Places the head (and the camera, in world space) from the aircraft pose, the pilot's look direction and a few
// millimetres of ground-roll shake, engine vibration and G-load head sag.
function updateCamera(dt) {
  aircraft.position.copy(state.position);
  aircraft.quaternion.copy(state.quaternion);

  const out = state.out;
  const eye = cockpit.eyePosition;
  let dx = 0;
  let dy = 0;
  let dz = 0;
  let rx = 0;
  let ry = 0;

  const rpm = state.engine.running ? state.engine.rpm : 0;
  if (rpm > 200) {
    vibPhase += dt * 2 * Math.PI * (rpm / 60);
    const a = 0.00025 * clamp(rpm / 2000, 0.3, 1.2);
    dx += Math.sin(vibPhase * 0.5) * a * 0.6;
    dy += Math.sin(vibPhase) * a;
    ry += Math.sin(vibPhase * 0.7) * 0.00008;
  }
  if (state.onGround && !state.crashed) {
    const k = clamp((out.groundSpeedKt ?? 0) / 55, 0, 1);
    if (k > 0.01) {
      const t = simTime;
      const a = 0.0012 * k;
      dy += (Math.sin(t * 53) * 0.6 + Math.sin(t * 91.3 + 1.7) * 0.4) * a;
      dx += Math.sin(t * 37 + 0.4) * a * 0.5;
      rx += Math.sin(t * 61 + 2.1) * 0.0007 * k;
    }
  }
  gSmooth += ((out.gLoad ?? 1) - gSmooth) * Math.min(1, dt * 6);
  dy -= clamp((gSmooth - 1) * 0.006, -0.015, 0.03);

  head.position.set(eye.x + dx, eye.y + dy, eye.z + dz);
  head.rotation.set(look.pitch * DEG + rx, look.yaw * DEG + ry, 0);

  aircraft.updateMatrixWorld(true);
  head.matrixWorld.decompose(worldPos, worldQuat, worldScale);
  camera.position.copy(worldPos);
  camera.quaternion.copy(worldQuat);
  const fov = viewFov(look.fov, camera.aspect);
  if (camera.fov !== fov) {
    camera.fov = fov;
    camera.updateProjectionMatrix();
  }
}

let lastCallKey = '';
let lastCallCheck = 0;
function syncAtcCalls(nowMs) {
  if (nowMs - lastCallCheck < 250) return;
  lastCallCheck = nowMs;
  hud.setHint(atc.hint());
  const calls = atc.playerCalls();
  const key = `${calls.map((c) => c.id).join(',')}|${avionics.com1.active}`;
  if (key === lastCallKey) return;
  lastCallKey = key;
  hud.setAtcCalls(calls, (id) => atc.sayPlayer(id));
}

// Dynamic resolution: drop the pixel ratio when frames stay slow, restore it when they stay fast.
const perf = { ema: 16, slow: 0, fast: 0, lastRaise: -Infinity };
function adaptResolution(dt, nowS) {
  if (!started || paused || dt > 0.25) return;
  const ms = dt * 1000;
  perf.ema += (ms - perf.ema) * 0.08;
  perf.slow = perf.ema > SLOW_FRAME_MS ? perf.slow + dt : 0;
  perf.fast = perf.ema < FAST_FRAME_MS ? perf.fast + dt : 0;
  const floor = Math.min(MIN_PIXEL_RATIO, ratioCeiling);
  let next = pixelRatio;
  if (perf.slow >= SLOW_HOLD_S && pixelRatio > floor) {
    next = Math.max(floor, pixelRatio - RATIO_STEP);
    // Dropping soon after a raise means the higher ratio is too heavy; stop going back up to it.
    if (nowS - perf.lastRaise < 30) ratioCeiling = next;
  } else if (perf.fast >= FAST_HOLD_S && pixelRatio < ratioCeiling) {
    next = Math.min(ratioCeiling, pixelRatio + RATIO_STEP);
    perf.lastRaise = nowS;
  }
  if (next !== pixelRatio) {
    pixelRatio = next;
    perf.slow = 0;
    perf.fast = 0;
    perf.ema = 16;
    resize();
  }
}

// ---------------------------------------------------------------------------------------------
// Main loop
// ---------------------------------------------------------------------------------------------

let accumulator = 0;
let lastFrame = 0;
const env = {
  windFromTrueDeg: WEATHER.windFromTrueDeg,
  windSpeedKt: WEATHER.windSpeedKt,
  surfaceAt: null,
  obstacleAt: null, // building collisions; filled in as the airport and city are built
};
const obstacles = createObstacles();

function frame(nowMs) {
  requestAnimationFrame(frame);
  const rawDt = lastFrame ? (nowMs - lastFrame) / 1000 : 0;
  lastFrame = nowMs;
  const dt = clamp(rawDt, 0, MAX_FRAME_DT);
  const running = started && !paused;

  if (running) {
    controlsApi.update(dt);
    announceMixture(nowMs);
    accumulator += dt;
    let steps = 0;
    while (accumulator >= PHYSICS_DT && steps < MAX_SUBSTEPS) {
      stepAircraft(state, controls, PHYSICS_DT, env);
      accumulator -= PHYSICS_DT;
      steps++;
    }
    if (steps === MAX_SUBSTEPS) accumulator = 0;
    simTime += dt;
    traffic.update(dt);
    atc.update(state, dt);
    instruments.update(state, avionics, dt);
    cockpit.update(controls, state, dt);
    audio.update(state, controls, dt);
    if (state.crashed && !crashShown) {
      crashShown = true;
      hud.showCrash(state.crashReason, restart);
    }
    syncAtcCalls(nowMs);
  }

  updateCamera(running ? dt : 0);
  sky.update(camera, simTime, camera.position);
  terrain.update(camera, simTime);
  airport.update(camera, simTime);
  buildings?.update(camera); // still building while the start screen shows the game

  hud.setStatus(state, controls, { paused });
  if (!hud.touch.throttleDragging) hud.setThrottleDisplay(controls.throttle);

  renderer.render(scene, camera);
  adaptResolution(rawDt, nowMs / 1000);
}

// ---------------------------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------------------------

async function boot() {
  hud.setProgress(0.02, 'Loading map data…');
  const [meta, maskImg, airportJson, buildingsJson] = await Promise.all([
    loadJson('nyc-meta.json'),
    loadImage('nyc-mask.png'),
    loadJson('lga-airport.json'),
    loadJson('nyc-buildings.json'),
  ]);
  hud.setProgress(0.25, 'Building terrain…');
  await new Promise((r) => setTimeout(r, 0));

  sky = createSky(renderer, scene, { quality });
  terrain = createTerrain(maskImg, meta, { quality });
  scene.add(terrain.object);

  hud.setProgress(0.3, 'Building LaGuardia…');
  await new Promise((r) => setTimeout(r, 0));
  const terminals = (airportJson.terminals ?? []).filter((t) => {
    if (!Array.isArray(t.ring) || t.ring.length < 3) return false;
    const c = ringCentroid(t.ring);
    return terrain.isAirport(c.x, c.z);
  });
  airport = createAirport({ ...airportJson, terminals }, { quality, terrain, obstacles });
  env.obstacleAt = (x, y, z) => obstacles.hit(x, y, z);
  scene.add(airport.object);
  startPosition = airport.startPosition;
  env.surfaceAt = (x, z) => (airport.isPaved(x, z) ? 'paved' : terrain.surfaceAt(x, z));

  // The cockpit goes in next so the game renders behind the start screen while the city builds.
  hud.setProgress(0.33, 'Preparing the cockpit…');
  await new Promise((r) => setTimeout(r, 0));
  instruments = new Instruments({ size: low ? 256 : 512 });
  cockpit = createCockpit(instruments);
  aircraft.add(cockpit.group);
  scene.add(aircraft);
  for (const h of cockpit.hotspots) hotspotByObject.set(h.object, h.action);

  controlsApi = createControls(renderer.domElement, hud);
  ({ controls, look } = controlsApi);
  state = freshState();
  wireInput();

  if (import.meta.env.DEV) {
    window.__sim = {
      get state() {
        return state;
      },
      controls,
      look,
      avionics,
      atc,
      camera,
      renderer,
      scene,
      get paused() {
        return paused;
      },
      perf,
      obstacles,
    };
  }

  updateCamera(0);
  instruments.update(state, avionics, 0);
  cockpit.update(controls, state, 0);
  sky.update(camera, 0, camera.position);
  renderer.render(scene, camera);
  requestAnimationFrame(frame);
  hud.setLive();

  hud.setProgress(0.35, 'Building New York…');
  buildings = await createBuildingsAsync(buildingsJson, terrain, {
    quality,
    obstacles,
    onProgress: (f) => hud.setProgress(0.35 + 0.55 * f, 'Building New York…'),
  });
  scene.add(buildings.object);

  hud.setProgress(0.92, 'Adding bridges and landmarks…');
  await new Promise((r) => setTimeout(r, 0));
  scene.add(createLandmarks(terrain, { quality }).object);

  traffic = createTraffic(airport, { onEvent: (e) => atc.trafficEvent(e) });
  scene.add(traffic.object);

  // Warm up the new shaders and textures behind the start screen so the first flying frame does not hitch.
  hud.setProgress(0.97, 'Warming up…');
  await new Promise((r) => setTimeout(r, 0));
  renderer.compile(scene, camera);

  hud.onStart(() => {
    audio.unlock();
    started = true;
    lastFrame = 0;
    if (resolveQuality() !== quality) hud.toast('Graphics change applies after reloading the page.', 4000);
    hud.toast(
      isTouch
        ? 'Parking brake is set. Tap PARK to release it and drag the throttle slider up. For takeoff clearance, open the radio button and call the tower.'
        : 'Parking brake is set. Press P (or tap BRAKE) to release it, then add full throttle with R or 0. For takeoff clearance, press O and call the tower.',
      7000,
    );
  });
  hud.setReady();
}

boot().catch((err) => {
  console.error('Flight simulator failed to start:', err);
  hud.setProgress(0, `Failed to start: ${err?.message ?? err}. Reload to try again.`);
});
