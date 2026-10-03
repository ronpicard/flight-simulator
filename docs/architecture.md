# Architecture

This is the module map and the contracts between modules. Plain ES modules, Three.js r186, bundled with Vite.

## Frames and units

- World frame: Three.js right-handed, `+X` east, `+Y` up, `-Z` north. 1 unit = 1 m. Origin is the LaGuardia (KLGA) reference point (`src/world/geo.js`). The ground and water surface are the plane `y = 0`.
- The altimeter shows `y` (in feet) plus `FIELD_ELEVATION_FT` (21 ft), so it reads field elevation on the runway.
- Magnetic heading = true heading + 13° (`trueToMagnetic` in `src/world/geo.js`).
- Aircraft body frame (same as a Three.js object): `-Z` forward (nose), `+Y` up, `+X` right wing. The origin is the centre of gravity. The aircraft `THREE.Group` takes the simulated `position` and `quaternion` directly.
- Angular velocity in the body frame (rad/s), right-hand rule about each body axis: `x` = pitch rate (positive = nose up), `y` = yaw rate (positive = nose left), `z` = roll rate (positive = roll left, because `+Z` points aft). Pilot conventions (`rollDeg` positive = right wing down, `turnRateDps` positive = right turn) appear only in the derived `out` values.

## Modules

### `src/sim/flightModel.js`: Cessna 172SP physics (no DOM, unit-tested)

```js
export const C172;                                 // constants (mass, geometry, coefficients, V-speeds)
export function createAircraftState(init);       // init: { x, z, headingTrueDeg, onGround: true, engineRunning: true }
export function stepAircraft(state, controls, dt, env); // mutates state; call at ~120 Hz
export function requestEngineStart(state);
export function requestEngineStop(state);
```

`controls` (written by input, read by the sim and the cockpit animation):

| field | range | meaning |
| --- | --- | --- |
| `elevator` | -1..1 | +1 = full aft yoke (nose up) |
| `aileron` | -1..1 | +1 = roll right |
| `rudder` | -1..1 | +1 = right pedal (yaw right, nosewheel steers right; its steering fades with ground speed, and tyre scrub damps yaw on the takeoff and landing roll) |
| `throttle` | 0..1 | |
| `mixture` | 0..1 | 1 = full rich (the default); leaning below 0.8 cuts fuel flow, below 0.5 power; 0 = idle cut-off (stops the engine) |
| `flaps` | 0..3 | detent index for 0°, 10°, 20°, 30° |
| `elevatorTrim` | -1..1 | +1 = nose-up trim |
| `brakes` | 0..1 | toe brakes, both wheels |
| `parkingBrake` | bool | |

`env`: `{ windFromTrueDeg, windSpeedKt, surfaceAt(x, z) -> 'paved' | 'grass' | 'water', obstacleAt(x, y, z) -> bool }`. `main.js` combines the terrain mask with the airport's paved areas, and `obstacleAt` comes from the obstacle registry below. When a wingtip, the nose, the tail, the cabin roof or a main wheel is inside a building, the aircraft crashes (`crashReason` 'Hit a building').

`state` (read-only for everything except the sim):

- `position`, `velocity` (world, m/s): `THREE.Vector3`; `quaternion`: `THREE.Quaternion`; `angularVelocity` (body, rad/s): `THREE.Vector3`.
- `engine`: `{ running, starting, rpm, fuelFlowGph, oilTempF, oilPressPsi, egtF, cht }`.
- `fuel`: `{ leftGal, rightGal }`, `flapsDeg` (actual, animated toward the detent at about 2°/s), `onGround`, `crashed`, `crashReason`.
- `out` (derived every step, the instruments' and HUD's source of truth): `iasKt`, `tasKt`, `groundSpeedKt`, `altitudeFt` (MSL), `aglFt`, `verticalSpeedFpm`, `pitchDeg` (+ nose up), `rollDeg` (+ right wing down), `headingTrueDeg`, `headingMagDeg`, `trackTrueDeg`, `turnRateDps` (+ right), `slip` (-1..1 ball deflection, + = ball right), `aoaDeg`, `gLoad`, `stallWarning`, `ammeterA`, `vacuumInHg`. Runway occupancy comes from the airport module (`runwayAt(x, z)`).

### `src/cockpit/instruments.js`: gauge faces drawn on canvases

```js
export class Instruments {
  constructor();                  // creates one CanvasTexture per gauge
  textures;                       // { asi, ai, alt, tc, hi, vsi, tach, engine, cdi, compass, radio, clock }
  update(state, avionics, dt);    // applies needle damping and gyro lag; redraws at <= 30 Hz
}
export function asiAngle(kt);     // pure value-to-needle-angle mappings (radians, 0 = 12 o'clock, clockwise)
export function altAngles(ft);    // { hundreds, thousands, tenThousands }
export function vsiAngle(fpm);
export function tachAngle(rpm);
```

`avionics` (owned by `src/audio/atc.js` and the UI): `{ radioOn, com1: { active, standby }, nav1: { active, standby }, xpdr: { code, mode }, kollsmanInHg, headingBug, obsDeg }`. `radioOn` starts true; while it is off, ATC is silent, no calls are offered and the radio displays are dark.

### `src/cockpit/cockpit.js`: 3D cockpit interior

```js
export function createCockpit(instruments) -> {
  group,          // THREE.Group in the aircraft body frame; add it to the aircraft group
  eyePosition,    // THREE.Vector3, the pilot's (left seat) eye point in the body frame
  hotspots,       // [{ object: THREE.Object3D, action: string }] clickable controls
  update(controls, state, dt), // animates yokes, pedals, throttle, mixture, flap lever, trim wheel, propeller
}
```

Hotspot `action` strings are handled by `src/main.js`: `engine-toggle`, `flaps-up`, `flaps-down`, `com1-swap`, `nav1-swap`, `kollsman-up`, `kollsman-down`, `parking-brake`, `atc-menu`.

### `src/world/*`: scenery

All builders take the preloaded data from `public/data/` and return `{ object: THREE.Object3D, update?(camera, timeSec) }`.

- `geo.js`: projection and constants (above).
- `sky.js`: `createSky(renderer, scene, { quality })` returns `{ sunDirection, sunLight, update(camera, t, focusPosition) }`. It sets lights, fog, the sky dome, the environment map and clouds, and enables shadows (a tight box around `focusPosition`) on high quality. The renderer must use ACES Filmic tone mapping at exposure 0.7 with a logarithmic depth buffer.
- `terrain.js`: `createTerrain(maskImage, meta, { quality })` returns `{ object, isWater, isLand, isPark, isAirport, surfaceAt, update }` (all lookups take `(x, z)`). It draws the ground and water shader from the land/water/park mask.
- `buildings.js`: `createBuildingsAsync(buildingsJson, terrain, { quality, onProgress, obstacles })` returns a Promise of `{ object, update(camera), stats }`. It covers the OSM skyline plus instanced low-rise filler on land.
- `airport.js`: `createAirport(airportJson, { quality, terrain, obstacles })` returns `{ object, startPosition: { x, z, headingTrueDeg }, runways, isPaved(x, z), runwayAt(x, z), update(camera, t) }`. The runway geometry, markings, taxiways, terminals, and tower.
- `landmarks.js`: `createLandmarks(terrain, { quality })` returns `{ object }`. It builds the bridges, the Statue of Liberty, the Unisphere, Citi Field and the Ravenswood stacks.
- `traffic.js`: scripted airliners on approach and departure, with an event hook that drives ATC chatter.
- `obstacles.js`: `createObstacles({ cellSize })` returns `{ addRing, addBox, addCylinder, hit(x, y, z), count }`, a spatial hash of solid building shapes for crash checks. The city builder registers OSM footprints and filler blocks, and the airport registers its terminals and tower.
- `mergeStatic.js`: `mergeStaticMeshes(root, { cellSize, keep, bakeColours })` bakes the static meshes under `root` into one mesh per material and roughly 1 km cell, which cuts draw calls. The airport and each airliner template use it. Mark animated or transparent parts with `userData.noMerge`, and mark geometry shared between objects with `userData.shared`.

### `src/audio/*`

- `audioEngine.js`: `createAudio()` returns `{ unlock(), setVolume(v), update(state, controls, dt), click() }`. It handles engine, wind, rolling, stall horn and starter sounds. It uses samples from `public/audio/` when they exist and falls back to synthesis.
- `atc.js`: `createAtc(audio, avionics)` returns `{ update(state, dt, events), playerCalls(), say(callId), onCaption(cb), hint() }`. `hint()` returns the HUD's next-step hint `{ title, text }`, built by the pure `nextStepHint(phase, flags, ctx)`. It plays scripted LaGuardia radio traffic through a VHF radio effect chain.

### `src/input/controls.js`, `src/ui/*`

- `createControls(domElement)` returns `{ controls, look: { yaw, pitch, fov }, update(dt), on(action, cb) }`. It merges keyboard, gamepad, touch and mouse-look input. The keyboard yoke and rudder stay where they are left (`X` centres them): a tap nudges the control a little, and a held key starts slowly and speeds up over about a second (`KB_FINE`). The arrow keys turn the view the same way. `look.fov` is the vertical field of view on a 16:9 screen; `viewFov(fov, aspect)` converts it for the actual screen so narrower screens keep the same horizontal extent.
- `src/ui/hud.js`: the HTML overlay, including the loading and start screen, help, mobile control surfaces, the ATC menu, and radio captions.

### `src/main.js`

Boots the renderer, loads the data, builds the world (the cockpit and airport first, so the game renders behind the start screen while the city builds), runs the fixed-step loop (physics at 120 Hz, render at display rate), and routes hotspot and UI actions.

## Data (`public/data/`)

Generated by `npm run data` (`scripts/build-nyc-data.mjs`) from OpenStreetMap (© OpenStreetMap contributors, ODbL). The files are committed so the app runs offline.

- `nyc-mask.png`: RGB raster covering the world bounds. R = water, G = park or vegetation, B = airport grass. The bounds are in `nyc-meta.json`.
- `nyc-meta.json`: `{ bounds: { minX, maxX, minZ, maxZ }, maskSize }`.
- `nyc-buildings.json`: `{ buildings: [[heightM, minHeightM, x0, z0, x1, z1, ...], ...] }`. Footprints are in world metres, rounded to 0.1 m, and rings are open (no repeated first point), with a negative shoelace sum in (x, z).
- `lga-airport.json`: `{ runways: [{ ref, width, ends: [[x, z], [x, z]] }], taxiways: [{ ref, width, points }], aprons: [ring], terminals: [{ height, ring }], tower: { x, z, height } | null }`. Terminals include every building in the LGA bounding box, so `main.js` keeps only those on the airport mask.
