// Cockpit audio for the Cessna 172: engine, starter, wind, ground roll, stall horn, flap motor,
// crash and switch clicks. Everything is synthesised; optional samples from
// `public/audio/manifest.json` are blended in when present.
//
// The mix is tuned for the cabin heard through a passive headset: bass-heavy, muffled, never
// harsh. The continuous graph is built once; only one-shots (chirps, thumps, clicks) create nodes.

const IDLE_RPM = 700;
const MAX_RPM = 2700;
const PARAM_INTERVAL = 1 / 30; // continuous parameters are retargeted at 30 Hz at most
const FLAP_DETENT_DEG = [0, 10, 20, 30];

const BASE_URL = import.meta.env?.BASE_URL ?? '/';

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const num = (v, d = 0) => (Number.isFinite(v) ? v : d);
const rand = (lo, hi) => lo + Math.random() * (hi - lo);

/** Resolves a manifest or caller URL: absolute and root-relative URLs pass through, others are BASE_URL-relative. */
function resolveUrl(url) {
  if (/^([a-z][a-z0-9+.-]*:|\/)/i.test(url)) return url;
  return BASE_URL + url.replace(/^\.\//, '');
}

/** Pink noise (Paul Kellet) with a crossfaded seam so it loops without a click. */
function makeNoiseBuffer(ctx, seconds) {
  const rate = ctx.sampleRate;
  const n = Math.floor(seconds * rate);
  const fade = Math.floor(0.05 * rate);
  const raw = new Float32Array(n + fade);
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  let b3 = 0;
  let b4 = 0;
  let b5 = 0;
  let b6 = 0;
  for (let i = 0; i < raw.length; i++) {
    const w = Math.random() * 2 - 1;
    b0 = 0.99886 * b0 + w * 0.0555179;
    b1 = 0.99332 * b1 + w * 0.0750759;
    b2 = 0.969 * b2 + w * 0.153852;
    b3 = 0.8665 * b3 + w * 0.3104856;
    b4 = 0.55 * b4 + w * 0.5329522;
    b5 = -0.7616 * b5 - w * 0.016898;
    raw[i] = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362;
    b6 = w * 0.115926;
  }
  const buffer = ctx.createBuffer(1, n, rate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < n; i++) data[i] = raw[i];
  for (let i = 0; i < fade; i++) {
    const k = i / fade;
    data[i] = raw[i] * k + raw[n + i] * (1 - k);
  }
  let sum = 0;
  for (let i = 0; i < n; i++) sum += data[i] * data[i];
  const gain = 0.4 / Math.sqrt(sum / n || 1);
  for (let i = 0; i < n; i++) data[i] *= gain;
  return buffer;
}

/** A PeriodicWave from per-harmonic amplitudes (index 0 = fundamental) and phases. */
function makeWave(ctx, amps, phases) {
  const real = new Float32Array(amps.length + 1);
  const imag = new Float32Array(amps.length + 1);
  for (let h = 1; h <= amps.length; h++) {
    const phi = phases ? phases[h - 1] : 0;
    real[h] = amps[h - 1] * Math.cos(phi);
    imag[h] = amps[h - 1] * Math.sin(phi);
  }
  return ctx.createPeriodicWave(real, imag);
}

/**
 * @param {{ context?: BaseAudioContext, loadSamples?: boolean }} [options] `context` lets tests inject an
 *   OfflineAudioContext; `loadSamples: false` skips the manifest fetch.
 */
export function createAudio(options = {}) {
  const AudioCtor = typeof window === 'undefined' ? null : window.AudioContext || window.webkitAudioContext;

  let ctx = options.context ?? null;
  let built = false;
  let volume = 0.8;
  let muted = false;

  const samples = { engineLoop: null, staticLoop: null, click: null };
  let engineLoopRpm = 2300;
  let ready = Promise.resolve(null);

  // Graph nodes, filled by build().
  let master;
  let live;
  let noiseBuf;
  const n = {};

  // Per-frame bookkeeping.
  const prev = {
    onGround: null,
    running: null,
    starting: false,
    crashed: false,
    spinning: false,
    airVsFpm: 0,
  };
  let paramAcc = PARAM_INTERVAL;
  let lopeTimer = 0;
  let lopeJitter = 0;
  let lopeLump = 1;
  let catchUntil = 0;
  let catchTimer = 0;
  let catchFire = 1;
  let rollDistance = 0;
  let nextBumpAt = 15;
  let sampleSource = null;
  let sampleLevel = 0;

  // ---- helpers -----------------------------------------------------------------------------

  const makeNoiseSource = (loop = true) => {
    const src = ctx.createBufferSource();
    src.buffer = noiseBuf;
    src.loop = loop;
    if (loop) src.loopStart = 0;
    return src;
  };

  const startLoopingNoise = (src) => src.start(0, Math.random() * noiseBuf.duration * 0.9);

  const chain = (...nodes) => {
    for (let i = 0; i < nodes.length - 1; i++) nodes[i].connect(nodes[i + 1]);
    return nodes[nodes.length - 1];
  };

  const filter = (type, freq, q = 0.7) => {
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    return f;
  };

  const gainNode = (value = 0) => {
    const g = ctx.createGain();
    g.gain.value = value;
    return g;
  };

  const osc = (type, freq, wave) => {
    const o = ctx.createOscillator();
    if (wave) o.setPeriodicWave(wave);
    else o.type = type;
    o.frequency.value = freq;
    o.start();
    return o;
  };

  const target = (param, value, tc, t) => param.setTargetAtTime(num(value), t, tc);

  /** A filtered noise one-shot with an optional filter sweep and an attack/decay envelope. */
  const burst = ({ type = 'bandpass', f0, f1, q = 1, peak, attack = 0.005, dur, when, dest }) => {
    const t = when ?? ctx.currentTime;
    const src = makeNoiseSource(false);
    const f = filter(type, f0, q);
    if (f1) f.frequency.exponentialRampToValueAtTime(f1, t + dur);
    const g = gainNode(0);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(peak, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    chain(src, f, g, dest ?? master);
    src.onended = () => {
      src.disconnect();
      f.disconnect();
      g.disconnect();
    };
    src.start(t, rand(0, Math.max(0, noiseBuf.duration - dur - 0.1)), dur + 0.02);
  };

  /** An oscillator one-shot that glides from f0 to f1 under a decaying envelope. */
  const tone = ({ type = 'sine', f0, f1, peak, attack = 0.004, dur, when, dest }) => {
    const t = when ?? ctx.currentTime;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(f0, t);
    if (f1) o.frequency.exponentialRampToValueAtTime(f1, t + dur);
    const g = gainNode(0);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(peak, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    chain(o, g, dest ?? master);
    o.onended = () => {
      o.disconnect();
      g.disconnect();
    };
    o.start(t);
    o.stop(t + dur + 0.02);
  };

  // ---- graph -------------------------------------------------------------------------------

  function build() {
    if (built || !ctx) return;
    built = true;

    noiseBuf = makeNoiseBuffer(ctx, 4);

    // master -> limiter -> speakers. ATC connects its radio chain to `master`.
    master = gainNode(volume * volume);
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -10;
    limiter.knee.value = 12;
    limiter.ratio.value = 6;
    limiter.attack.value = 0.005;
    limiter.release.value = 0.2;
    chain(master, limiter, ctx.destination);

    // `live` carries every continuous sound so a crash can silence them together.
    live = gainNode(1);
    live.connect(master);

    buildEngine();
    buildStarter();
    buildAirflow();
    buildGround();
    buildHorn();
    buildFlaps();
  }

  function buildEngine() {
    // Harmonic series of the 4-cylinder firing frequency: strong 1st and 2nd, decaying upper
    // harmonics, with fixed per-harmonic wobble standing in for uneven cylinders.
    const unevenness = [1, 0.93, 1.08, 0.88, 1.05, 0.9, 1.1, 0.95, 0.85, 1.07, 0.92, 1.04];
    const amps = [];
    const phases = [];
    for (let h = 1; h <= 24; h++) {
      const base = h === 1 ? 0.9 : h === 2 ? 1 : 1 / Math.pow(h - 1, 1.1);
      amps.push(base * unevenness[h % unevenness.length]);
      phases.push(h * 0.7 + Math.sin(h * 2.3));
    }
    const engineWave = makeWave(ctx, amps, phases);

    // Chug pulse: exhaust puffs as a pulse-like LFO.
    const pulseAmps = [];
    for (let h = 1; h <= 10; h++) pulseAmps.push(1 / h);
    const pulseWave = makeWave(ctx, pulseAmps, pulseAmps.map(() => -Math.PI / 2));

    // Half-order (one per crank revolution) component from cylinder-to-cylinder differences.
    const subWave = makeWave(ctx, [1, 0.5, 0.25, 0.12], [0, 1, 2, 3]);

    n.engOsc = osc('sine', 25, engineWave);
    n.engOscGain = gainNode(0.55);
    n.engOsc.connect(n.engOscGain);

    n.engSub = osc('sine', 12, subWave);
    n.engSubGain = gainNode(0.14);
    n.engSub.connect(n.engSubGain);

    // Exhaust chug: noise -> bandpass -> amplitude pulsed at the firing frequency.
    n.chugBand = filter('bandpass', 200, 0.9);
    n.chugAmp = gainNode(0.3);
    n.chugLfo = osc('sine', 25, pulseWave);
    n.chugDepth = gainNode(0.3);
    const chugSrc = makeNoiseSource();
    startLoopingNoise(chugSrc);
    chain(chugSrc, n.chugBand, n.chugAmp);
    chain(n.chugLfo, n.chugDepth, n.chugAmp.gain);
    n.chugOut = gainNode(0.9);
    n.chugAmp.connect(n.chugOut);

    // Low rumble (40-90 Hz).
    n.rumble = osc('triangle', 45);
    n.rumbleGain = gainNode(0.3);
    n.rumble.connect(n.rumbleGain);

    // Everything above feeds the cabin/headset lowpass, whose cutoff rises with rpm.
    n.engMix = gainNode(1);
    [n.engOscGain, n.engSubGain, n.chugOut, n.rumbleGain].forEach((g) => g.connect(n.engMix));
    n.engLP = filter('lowpass', 600, 0.7);
    n.synthBus = gainNode(1);
    n.engGain = gainNode(0);
    chain(n.engMix, n.engLP, n.synthBus, n.engGain, live);

    // Optional recorded loop joins after the lowpass (it is already a cabin recording).
    n.sampleGain = gainNode(1);
    n.sampleGain.connect(n.engGain);
  }

  function buildStarter() {
    // Starter motor whine: ~380 Hz sawtooth with harmonics plus a little noise.
    n.whine1 = osc('sawtooth', 380);
    n.whine2 = osc('triangle', 760);
    n.whine2Gain = gainNode(0.4);
    n.whine2.connect(n.whine2Gain);
    n.whineLP = filter('lowpass', 2400, 0.7);
    n.whineMod = gainNode(0.12);
    n.whine1.connect(n.whineLP);
    n.whine2Gain.connect(n.whineLP);
    const hissSrc = makeNoiseSource();
    startLoopingNoise(hissSrc);
    n.whineHiss = gainNode(0.45);
    chain(hissSrc, filter('bandpass', 1800, 1.2), n.whineHiss, n.whineLP);
    n.starterGain = gainNode(0);
    chain(n.whineLP, n.whineMod, n.starterGain, live);

    // Slow cranking chugs at the compression rate: two per crank revolution.
    const pulseAmps = [1, 0.5, 0.33, 0.25, 0.2, 0.16];
    n.crankLfo = osc('sine', 3, makeWave(ctx, pulseAmps, pulseAmps.map(() => -Math.PI / 2)));
    n.crankChugAmp = gainNode(0.4);
    n.crankDepth = gainNode(0.4);
    chain(n.crankLfo, n.crankDepth, n.crankChugAmp.gain);
    const crankSrc = makeNoiseSource();
    startLoopingNoise(crankSrc);
    n.crankLP = filter('lowpass', 220, 1.5);
    n.crankGain = gainNode(0);
    chain(crankSrc, n.crankLP, n.crankChugAmp, n.crankGain, live);
    // The compression pulses also load the starter whine.
    n.crankWhineDepth = gainNode(0.05);
    chain(n.crankLfo, n.crankWhineDepth, n.whineMod.gain);
  }

  function buildAirflow() {
    // Wind: bandpassed pink noise rising in pitch with speed, plus low buffeting and a hiss.
    n.windBand = filter('bandpass', 300, 0.5);
    n.windGain = gainNode(0);
    const windSrc = makeNoiseSource();
    startLoopingNoise(windSrc);
    chain(windSrc, n.windBand, n.windGain, live);

    n.windLow = filter('lowpass', 140, 0.7);
    n.windLowGain = gainNode(0);
    const lowSrc = makeNoiseSource();
    startLoopingNoise(lowSrc);
    chain(lowSrc, n.windLow, n.windLowGain, live);

    n.hissBand = filter('bandpass', 2600, 0.8);
    n.hissLP = filter('lowpass', 3500, 0.7);
    n.hissGain = gainNode(0);
    const hissSrc = makeNoiseSource();
    startLoopingNoise(hissSrc);
    chain(hissSrc, n.hissBand, n.hissLP, n.hissGain, live);
  }

  function buildGround() {
    n.rollLP = filter('lowpass', 80, 0.8);
    n.rollGain = gainNode(0);
    const rollSrc = makeNoiseSource();
    startLoopingNoise(rollSrc);
    chain(rollSrc, n.rollLP, n.rollGain, live);

    // Runway joints and bumps: resonant lowpassed noise whose gain is struck then decays.
    n.bumpLP = filter('lowpass', 90, 3);
    n.bumpGain = gainNode(0);
    const bumpSrc = makeNoiseSource();
    startLoopingNoise(bumpSrc);
    chain(bumpSrc, n.bumpLP, n.bumpGain, live);
  }

  function buildHorn() {
    // Pneumatic reed: ~1650 Hz with harmonics, a slow waver and a fast flutter.
    const hornWave = makeWave(ctx, [1, 0.5, 0.6, 0.25, 0.2, 0.1]);
    n.horn1 = osc('sine', 1650, hornWave);
    n.horn2 = osc('sine', 1662, hornWave);
    n.waverLfo = osc('sine', 6.5);
    n.waverDepth = gainNode(14);
    n.waverLfo.connect(n.waverDepth);
    n.waverDepth.connect(n.horn1.frequency);
    n.waverDepth.connect(n.horn2.frequency);
    n.hornMix = gainNode(0.5);
    n.hornAm = gainNode(0.88);
    n.flutterLfo = osc('sine', 33);
    n.flutterDepth = gainNode(0.12);
    chain(n.flutterLfo, n.flutterDepth, n.hornAm.gain);
    n.horn1.connect(n.hornMix);
    n.horn2.connect(n.hornMix);
    n.hornLP = filter('lowpass', 3800, 0.7);
    n.hornGain = gainNode(0);
    chain(n.hornMix, n.hornAm, n.hornLP, n.hornGain, live);
  }

  function buildFlaps() {
    n.flapOsc = osc('sawtooth', 200);
    n.flapLP = filter('lowpass', 1100, 1);
    n.flapGain = gainNode(0);
    chain(n.flapOsc, n.flapLP, n.flapGain, live);
    const whirSrc = makeNoiseSource();
    startLoopingNoise(whirSrc);
    n.flapWhir = gainNode(0.5);
    chain(whirSrc, filter('bandpass', 520, 2), n.flapWhir, n.flapGain);
  }

  // ---- samples -----------------------------------------------------------------------------

  async function loadBuffer(url) {
    if (!url || !ensure()) return null;
    const resolved = resolveUrl(url);
    try {
      const res = await fetch(resolved);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await ctx.decodeAudioData(await res.arrayBuffer());
    } catch (err) {
      console.warn(`audio: could not load ${resolved}`, err);
      return null;
    }
  }

  async function loadManifest() {
    let manifest = null;
    try {
      const res = await fetch(`${BASE_URL}audio/manifest.json`);
      if (res.ok) manifest = await res.json();
    } catch {
      // No manifest (or a dev server's HTML fallback): stay with pure synthesis.
    }
    if (!manifest || typeof manifest !== 'object') return null;

    const jobs = [];
    const eng = manifest.engineLoop;
    if (eng && typeof eng.url === 'string' && Number.isFinite(eng.rpm) && eng.rpm > 0) {
      engineLoopRpm = eng.rpm;
      jobs.push(loadBuffer(eng.url).then((b) => b && attachEngineLoop(b)));
    }
    if (typeof manifest.staticLoop === 'string') {
      jobs.push(loadBuffer(manifest.staticLoop).then((b) => (samples.staticLoop = b)));
    }
    if (typeof manifest.click === 'string') {
      jobs.push(loadBuffer(manifest.click).then((b) => (samples.click = b)));
    }
    await Promise.all(jobs);
    return manifest;
  }

  function attachEngineLoop(buffer) {
    samples.engineLoop = buffer;
    sampleSource = ctx.createBufferSource();
    sampleSource.buffer = buffer;
    sampleSource.loop = true;
    sampleSource.playbackRate.value = 1;
    sampleSource.connect(n.sampleGain);
    sampleSource.start();
    // Texture layer: scale the recording to about 30 % of the synthesised engine's nominal level
    // (about 0.19 RMS before the rpm-driven engine gain), so synthesis stays primary.
    const data = buffer.getChannelData(0);
    let sum = 0;
    for (let i = 0; i < data.length; i++) sum += data[i] * data[i];
    const rms = Math.sqrt(sum / (data.length || 1));
    sampleLevel = rms > 1e-5 ? clamp((0.3 * 0.19) / rms, 0.05, 4) : 0;
  }

  // ---- public control ----------------------------------------------------------------------

  function ensure() {
    if (!ctx && AudioCtor) {
      try {
        ctx = new AudioCtor({ latencyHint: 'interactive' });
      } catch (err) {
        console.warn('audio: could not create an AudioContext', err);
        return false;
      }
    }
    if (!ctx) return false;
    if (!built) {
      build();
      if (options.loadSamples !== false) ready = loadManifest();
    }
    return true;
  }

  function applyMaster() {
    if (master) target(master.gain, muted ? 0 : volume * volume, 0.03, ctx.currentTime);
  }

  function unlock() {
    if (!ensure()) return;
    if (ctx.state !== 'running' && typeof ctx.startRendering !== 'function') {
      ctx.resume().catch((err) => console.warn('audio: could not resume the AudioContext', err));
    }
  }

  function setVolume(v) {
    volume = clamp(num(v, volume), 0, 1);
    applyMaster();
  }

  function setMuted(m) {
    muted = !!m;
    applyMaster();
  }

  function click() {
    if (!built) return;
    const t = ctx.currentTime;
    if (samples.click) {
      const src = ctx.createBufferSource();
      const g = gainNode(0.5);
      src.buffer = samples.click;
      chain(src, g, master);
      src.onended = () => {
        src.disconnect();
        g.disconnect();
      };
      src.start(t);
      return;
    }
    // Plastic switch: a bright tick, a body thunk, then a softer "clack" as it seats.
    burst({ f0: 2400, q: 1.4, peak: 0.9, attack: 0.001, dur: 0.018, when: t });
    tone({ f0: 240, f1: 150, peak: 0.12, attack: 0.002, dur: 0.035, when: t });
    burst({ f0: 1700, q: 1.6, peak: 0.5, attack: 0.001, dur: 0.014, when: t + 0.045 });
    tone({ f0: 190, f1: 120, peak: 0.06, attack: 0.002, dur: 0.03, when: t + 0.045 });
  }

  // ---- one-shot events ---------------------------------------------------------------------

  function touchdown(sinkFpm, groundSpeedKt) {
    const t = ctx.currentTime;
    if (sinkFpm > 50 && groundSpeedKt > 30) {
      // Tyre chirp: a short resonant noise burst with a rising sweep.
      const level = clamp(0.35 + sinkFpm / 500, 0.35, 1);
      burst({ f0: 850, f1: 1500, q: 7, peak: 0.55 * level, attack: 0.012, dur: 0.3, when: t });
      burst({ f0: 1100, f1: 1900, q: 5, peak: 0.25 * level, attack: 0.02, dur: 0.22, when: t + 0.03 });
    }
    if (sinkFpm > 80) {
      // Gear thump; harder landings are deeper and louder.
      const hard = clamp((sinkFpm - 80) / 600, 0.05, 1);
      tone({ f0: 95, f1: 38, peak: 0.1 + 0.4 * hard, attack: 0.006, dur: 0.18 + 0.2 * hard, when: t });
      burst({ type: 'lowpass', f0: 260, f1: 80, q: 1.5, peak: 0.5 + 1.2 * hard, attack: 0.004, dur: 0.22, when: t });
      if (sinkFpm > 300) {
        // Hard landing: the airframe rattles after the strike.
        burst({ type: 'bandpass', f0: 420, f1: 180, q: 1, peak: 0.5 * hard, attack: 0.01, dur: 0.45, when: t + 0.05 });
      }
    }
  }

  function crash() {
    const t = ctx.currentTime;
    burst({ f0: 1400, f1: 240, q: 0.8, peak: 2.2, attack: 0.003, dur: 0.7, when: t });
    burst({ type: 'lowpass', f0: 600, f1: 90, q: 1, peak: 2.5, attack: 0.004, dur: 0.9, when: t });
    tone({ f0: 80, f1: 28, peak: 0.6, attack: 0.004, dur: 0.6, when: t });
    for (let i = 0; i < 7; i++) {
      burst({ f0: rand(500, 1800), q: 1.2, peak: rand(0.4, 1.1), attack: 0.002, dur: rand(0.04, 0.12), when: t + rand(0.05, 0.8) });
    }
  }

  function engineCatch() {
    const t = ctx.currentTime;
    // Cough and catch: a few uneven low pulses as the cylinders pick up.
    [0, 0.17, 0.3].forEach((dt, i) => {
      burst({ f0: 280 - i * 40, f1: 130, q: 0.9, peak: [1.4, 1.8, 1.1][i], attack: 0.02, dur: 0.16, when: t + dt });
      tone({ f0: 80, f1: 55, peak: [0.22, 0.3, 0.18][i], attack: 0.015, dur: 0.15, when: t + dt });
    });
    catchUntil = 1.1;
    catchTimer = 0;
  }

  function shutdownTick() {
    const t = ctx.currentTime;
    tone({ f0: 140, f1: 70, peak: 0.16, attack: 0.003, dur: 0.07, when: t });
    burst({ type: 'lowpass', f0: 900, q: 0.8, peak: 0.6, attack: 0.002, dur: 0.04, when: t });
  }

  function bump(strength) {
    const t = ctx.currentTime;
    const p = n.bumpGain.gain;
    p.cancelScheduledValues(t);
    p.setValueAtTime(strength, t);
    p.setTargetAtTime(0, t, 0.04);
  }

  // ---- per-frame update --------------------------------------------------------------------

  function update(state, controls, dt) {
    if (!built || !state) return;
    dt = clamp(num(dt, 1 / 60), 0, 0.25);
    const eng = state.engine ?? {};
    const out = state.out ?? {};
    const ctl = controls ?? {};

    const rpm = clamp(num(eng.rpm), 0, 3500);
    const running = !!eng.running;
    const starting = !!eng.starting;
    const crashed = !!state.crashed;
    const onGround = !!state.onGround;
    const gs = Math.max(0, num(out.groundSpeedKt));

    // Edge-triggered one-shots run on every call.
    if (crashed && !prev.crashed) crash();
    if (running && prev.running === false && !crashed) engineCatch();
    if (rpm > 100) prev.spinning = true;
    else if (prev.spinning && rpm <= 40 && !starting && !running) {
      prev.spinning = false;
      if (!crashed) shutdownTick();
    }
    if (prev.onGround === false && onGround && !crashed) {
      const sink = Math.max(-prev.airVsFpm, -num(out.verticalSpeedFpm));
      touchdown(Math.max(0, sink), gs);
    }
    if (!onGround) prev.airVsFpm = num(out.verticalSpeedFpm);

    if (onGround && gs > 3 && !crashed) {
      rollDistance += gs * 0.5144 * dt;
      const jointSpacing = out.onRunway === false ? rand(2.5, 6) : 15;
      let guard = 0;
      while (rollDistance >= nextBumpAt && guard++ < 3) {
        nextBumpAt += jointSpacing;
        const strength = clamp(gs / 40, 0.15, 1) * (out.onRunway === false ? rand(0.3, 0.9) : rand(0.6, 1.3)) * 0.8;
        bump(strength);
        if (out.onRunway !== false) {
          // Nosewheel then main wheels: a double thump.
          const p = n.bumpGain.gain;
          const t2 = ctx.currentTime + 0.11;
          p.setValueAtTime(strength * 0.75, t2);
          p.setTargetAtTime(0, t2, 0.04);
        }
      }
      if (rollDistance >= nextBumpAt) nextBumpAt = rollDistance + jointSpacing;
    } else if (!onGround) {
      rollDistance = 0;
      nextBumpAt = 15;
    }

    prev.onGround = onGround;
    prev.running = running;
    prev.starting = starting;
    prev.crashed = crashed;

    // Idle lope and catch flutter are driven by dt on every call; parameters are throttled.
    lopeTimer -= dt;
    const idleness = clamp(1 - (rpm - IDLE_RPM - 100) / 900, 0, 1) * (rpm > 50 ? 1 : 0);
    if (lopeTimer <= 0) {
      lopeTimer = rand(0.09, 0.23);
      lopeJitter = rand(-1, 1) * 0.03 * idleness;
      lopeLump = 1 + rand(-1, 1) * 0.45 * idleness;
    }
    if (catchUntil > 0) {
      catchUntil -= dt;
      catchTimer -= dt;
      if (catchTimer <= 0) {
        catchTimer = rand(0.07, 0.14);
        catchFire = lerpFlutter(catchUntil);
      }
      if (catchUntil <= 0) catchFire = 1;
    }

    paramAcc += dt;
    if (paramAcc < PARAM_INTERVAL) return;
    paramAcc = 0;

    const t = ctx.currentTime;
    const ias = Math.max(0, num(out.iasKt));
    const throttle = clamp(num(ctl.throttle), 0, 1);
    const rpmN = clamp(rpm / MAX_RPM, 0, 1.15);

    // Master gate: a crash silences all continuous sounds.
    target(live.gain, crashed ? 0 : 1, crashed ? 0.06 : 0.1, t);

    // Engine.
    const f = (rpm / 30) * (1 + lopeJitter); // 4-cylinder firing frequency, also the prop-blade rate
    const fSafe = Math.max(f, 0.5);
    const fire = running ? 1 : starting ? 0.15 : 0.7; // dry cranking and spin-down are not firing
    const level =
      (rpm < 5 ? 0 : 0.5 * Math.pow(rpmN, 0.9) * (0.65 + 0.35 * Math.max(throttle, running ? 0 : 0.4))) *
      fire *
      catchFire *
      lopeLump;
    target(n.engOsc.frequency, fSafe, 0.05, t);
    target(n.engSub.frequency, fSafe / 2, 0.05, t);
    target(n.chugLfo.frequency, fSafe, 0.05, t);
    target(n.chugBand.frequency, 150 + 250 * rpmN, 0.1, t);
    target(n.chugAmp.gain, 0.28 * lopeLump, 0.04, t);
    target(n.chugDepth.gain, 0.28 * lopeLump, 0.04, t);
    target(n.rumble.frequency, 40 + 50 * clamp(rpmN, 0, 1), 0.1, t);
    target(n.rumbleGain.gain, 0.28 + 0.15 * rpmN, 0.1, t);
    target(n.engLP.frequency, 600 + 1600 * clamp((rpm - IDLE_RPM) / (MAX_RPM - IDLE_RPM), 0, 1.1), 0.1, t);
    target(n.engGain.gain, level, 0.12, t);
    if (sampleSource) {
      target(sampleSource.playbackRate, clamp(rpm / engineLoopRpm, 0.3, 1.4), 0.08, t);
      target(n.sampleGain.gain, rpm < 100 ? 0 : sampleLevel, 0.1, t);
    }

    // Starter: whine plus slow cranking chugs at the cranking rpm.
    const crank = starting && !running;
    const crankRpm = Math.max(rpm, 60);
    target(n.starterGain.gain, crank ? 0.05 : 0, crank ? 0.08 : 0.15, t);
    target(n.whine1.frequency, 380 * (1 + 0.12 * clamp(rpm / 500, 0, 1)), 0.2, t);
    target(n.whine2.frequency, 760 * (1 + 0.12 * clamp(rpm / 500, 0, 1)), 0.2, t);
    target(n.crankLfo.frequency, crankRpm / 30, 0.1, t);
    target(n.crankGain.gain, crank ? 0.9 : 0, crank ? 0.08 : 0.2, t);

    // Wind and airflow.
    const q = Math.min(Math.pow(ias / 120, 2), 2.2);
    const slip = Math.abs(clamp(num(out.slip), -1, 1));
    target(n.windBand.frequency, 250 + 8 * ias, 0.15, t);
    target(n.windGain.gain, 0.12 * q, 0.15, t);
    target(n.windLowGain.gain, 0.2 * q, 0.15, t);
    target(n.hissGain.gain, 0.04 * q + 0.14 * slip * Math.min(ias / 100, 1.5), 0.15, t);

    // Ground roll.
    const gsN = clamp(gs / 55, 0, 1.5);
    target(n.rollLP.frequency, 60 + gs * 4, 0.1, t);
    target(n.rollGain.gain, onGround ? 0.2 * Math.pow(gsN, 0.8) : 0, 0.1, t);

    // Stall warning horn: about 80 ms fade in and out (time constant ~27 ms).
    target(n.hornGain.gain, out.stallWarning ? 0.3 : 0, 0.027, t);

    // Flap motor: runs while the flaps travel toward the selected detent.
    const detent = FLAP_DETENT_DEG[clamp(Math.round(num(ctl.flaps)), 0, 3)];
    const delta = detent - num(state.flapsDeg);
    const moving = Math.abs(delta) > 0.25;
    target(n.flapGain.gain, moving ? 0.045 : 0, 0.04, t);
    target(n.flapOsc.frequency, delta > 0 ? 196 : 206, 0.2, t);
  }

  // Catch flutter settles toward steady running as the timer runs out.
  function lerpFlutter(remaining) {
    const steady = 1 - clamp(remaining / 1.1, 0, 1);
    return clamp(rand(0.3, 1) + steady * 0.5, 0.3, 1);
  }

  return {
    get ctx() {
      return ctx;
    },
    get master() {
      ensure();
      return master ?? null;
    },
    samples,
    get staticBuffer() {
      return samples.staticLoop;
    },
    get ready() {
      return ready;
    },
    unlock,
    setVolume,
    setMuted,
    update,
    click,
    loadBuffer,
  };
}
