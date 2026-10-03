# Flight Simulator

A browser-based flight simulator. You fly a Cessna 172SP Skyhawk from a first-person cockpit, starting on runway 31 at New York LaGuardia (KLGA) with the engine running. It is built with Three.js, runs on desktop and mobile browsers, and needs no plugins.

Play it at <https://ronpicard.github.io/flight-simulator/>.

## Features

- **Cockpit:** a 3D C172SP steam-gauge cabin. Yokes, rudder pedals, throttle, mixture, flap lever and trim wheel all move with your inputs. The wing, struts, cowling and propeller are visible from your seat.
- **Gauges:** they are driven by the simulation:
  - the six-pack: airspeed, attitude, altimeter (with a Kollsman setting), turn coordinator, heading indicator and vertical speed;
  - the tachometer, engine cluster, VOR CDI tuned to the LGA VOR, clock and whiskey compass;
  - the radio stack and transponder.
- **Flight model:** a 6-degree-of-freedom C172 model with stall behaviour, prop wash, left-turning tendencies, ground handling, fuel burn and engine start/stop. Rotation is at 55 KIAS, Vy is 74 KIAS, and it cruises at about 110 KTAS at 2400 rpm.
- **New York:** coastline, parks and about 14,000 real building footprints from OpenStreetMap, plus procedural low-rise buildings across the boroughs. There are landmark models of the East River, Hudson, Verrazzano and George Washington bridges, the Statue of Liberty, Citi Field and the Unisphere.
- **LaGuardia:** runways with FAA markings, taxiways, terminals, the control tower, PAPIs, the runway 22 approach lights over Flushing Bay, and airliner arrivals landing on runway 22.
- **Radio:** scripted LaGuardia ATC played through a VHF radio filter. The radio starts switched on; you can turn it off in the ATC menu. You only hear the frequency tuned on COM1, as in a real aircraft. ATIS, Tower, Ground and New York Departure have their own traffic. Use the ATC menu to make your own calls.
- **Next-step hints:** a small card at the top right says what to do next: call Tower, climb out on runway heading, contact Departure, explore, or fly the straight-in and report two-mile final. On the straight-in it shows the bearing and distance to LaGuardia.
- **Sound:** synthesised engine, wind, rolling, stall-horn and flap-motor sounds, all following the simulation.

## Running it

It requires Node.js 20.19 or newer.

```bash
npm install
```

```bash
npm run dev
```

Open the URL Vite prints. The dev server listens on the local network, so you can also open it on a phone on the same Wi-Fi. Press **Start flying**; the first click also enables sound.

Other commands:

| Command | Purpose |
| --- | --- |
| `npm run build` | Production build into `dist/` (static files, host anywhere) |
| `npm run preview` | Serve the production build |
| `npm test` | Unit tests (Vitest) |
| `npm run lint` | ESLint |
| `npm run data` | Rebuild `public/data/` from OpenStreetMap through Overpass (slow, network) |
| `npm run atc-audio` | Regenerate the ATC voice clips (macOS only; add `-- --force` to overwrite) |

Every push to `main` runs lint, tests and the build, then deploys `dist/` to GitHub Pages (`.github/workflows/deploy.yml`).

## Flying

Your first flight:

1. Press **P** to release the parking brake.
2. Open the ATC menu with **O** and call "ready for departure". Wait for your takeoff clearance.
3. Apply full throttle with **0**, or hold **R**. Keep the centreline with small rudder inputs (**Q**/**E**); the pedals stay where you leave them, so press **X** to centre them.
4. At 55 KIAS, hold **S** briefly to ease the yoke back. The yoke stays where you leave it, so tap **W** to lower the nose again, or press **X** to centre it.
5. Climb at 74 KIAS. When Tower hands you off, tune Departure on 120.40 in the ATC panel and check in.

| Action | Keyboard | Touch |
| --- | --- | --- |
| Pitch and roll | W/S/A/D: hold to move the yoke; it stays where you leave it. A tap nudges the yoke a little, and a longer hold speeds up | Left yoke pad |
| Rudder and nosewheel | Q / E: hold to move the pedals; they stay where you leave them. A tap nudges them a little | Rudder buttons |
| Centre yoke and rudder | X | — |
| Throttle | R / F, PageUp / PageDown, 1–9 and 0 for presets, Shift+F for idle | Right throttle lever |
| Flaps | G or `]` to extend, T or `[` to retract | Flap buttons |
| Elevator trim | U / J (Home / End) | Trim buttons |
| Brakes | Space (hold); P is the parking brake | BRAKE (hold) |
| Engine start/stop | I | Engine button |
| Mixture | Starts full rich. Hold `,` to lean and `.` to enrich; M toggles full rich / idle cut-off | Lean / Rich buttons |
| Look around and zoom | Arrow keys (hold to turn your head; the view stays), drag the mouse, mouse wheel; C or double-click resets | Drag, pinch; double-tap resets |
| ATC menu, help, data overlay, pause | O, H, V, Esc | Top bar |

On desktop, a key legend with the yoke, rudder and trim positions stays in the top-left corner (bottom-left on narrow windows); click its header to collapse it, or press **K** (or the keys button in the top bar) to hide or show it. You can also click controls in the cockpit: the flap lever, the magneto key, the COM/NAV swap buttons, the altimeter knob, the parking brake and the yoke mic switch. A gamepad with standard mapping is supported.

Frequencies:

| Frequency | Station |
| --- | --- |
| 127.05 | LGA ATIS |
| 118.70 | LGA Tower |
| 121.70 | LGA Ground |
| 120.40 | New York Departure |

The altimeter setting is 30.12.

## Project layout

See [`docs/architecture.md`](docs/architecture.md) for the module map, coordinate frames and the contracts between the simulation, cockpit, scenery, audio and UI.

## Credits and licences

- **Map data:** © OpenStreetMap contributors, available under the [Open Database License](https://www.openstreetmap.org/copyright). The files in `public/data/` are derived from it.
- **Propeller texture loop:** `public/audio/airplane-prop-loop.wav`, from "Airplane Prop Loop" by AntumDeluge ([OpenGameArt](https://opengameart.org/content/airplane-prop-loop)), licensed under CC-BY 3.0. It was converted to mono WAV.
- **Radio static:** `public/audio/radio-static.m4a`, from "Frequency Static Sound Effects" by bretbernhoft ([OpenGameArt](https://opengameart.org/content/frequency-static-sound-effects)), CC0. It was converted to AAC.
- **ATC voices:** the clips in `public/audio/atc/` were synthesised with macOS system voices by `scripts/generate-atc-audio.mjs`. Apple's licence for these voices covers personal, non-commercial use. Regenerate them, or replace them with another TTS engine, before distributing the project commercially.
- **No real recordings:** No openly licensed recordings of a real Cessna 172 or real ATC were found, so the engine is synthesised and the radio traffic is scripted.
- **Trademarks:** "Cessna" and "Skyhawk" are trademarks of Textron Aviation. This project is not affiliated with Textron Aviation or Microsoft.
