// ATC radio: scripted LaGuardia traffic and the player's call menu, played through a VHF
// radio effect chain. Clips and captions come from atcScript.js.
//
// Realism rules: one transmission at a time per frequency (a queue with 0.8-3 s gaps), and
// only the frequency tuned on COM1 is audible. Other frequencies still "transmit" on schedule,
// silently and without captions, so the player has to tune a frequency to hear it.
// The radio starts on (avionics.radioOn) and the player can switch it off; while it is off
// nothing is audible and the player has no calls.

import {
  FREQ,
  CALLSIGNS,
  GROUND_EXCHANGES,
  DEPARTURE_EXCHANGES,
  LINE_BY_ID,
  SQUAWK_CODE,
  freqLabel,
  trafficLineIds,
} from './atcScript.js';
import { MAGNETIC_VARIATION_DEG } from '../world/geo.js';

export const PHASES = [
  'ground-holding',
  'cleared-takeoff',
  'airborne-tower',
  'departure-handoff',
  'departure',
  'inbound',
  'cleared-land',
  'landed',
];

const NM_M = 1852;
const HANDOFF_AGL_FT = 600;
const HANDOFF_DISTANCE_M = 2 * NM_M;
const UNCLEARED_ROLL_KT = 30;

// A takeoff roll started while holding without a takeoff clearance.
export function isUnclearedTakeoff(state, flags = {}) {
  const gs = state?.out?.groundSpeedKt ?? 0;
  return gs > UNCLEARED_ROLL_KT && !flags.takeoffCleared;
}

// Pure phase machine. `state` is the flight-model state; `flags` is
// { takeoffCleared, departureCheckedIn, inboundRequested, landingCleared }.
// A takeoff roll without clearance also advances to 'cleared-takeoff' (the tower then issues
// the deviation call); the flight continues normally from there.
export function nextPhase(phase, state, flags = {}) {
  const out = state?.out ?? {};
  const onGround = state?.onGround ?? true;
  const agl = out.aglFt ?? 0;
  const pos = state?.position ?? { x: 0, z: 0 };
  switch (phase) {
    case 'ground-holding':
      return flags.takeoffCleared || isUnclearedTakeoff(state, flags) ? 'cleared-takeoff' : phase;
    case 'cleared-takeoff':
      return !onGround ? 'airborne-tower' : phase;
    case 'airborne-tower':
      if (!onGround && (agl > HANDOFF_AGL_FT || Math.hypot(pos.x, pos.z) > HANDOFF_DISTANCE_M)) {
        return 'departure-handoff';
      }
      return phase;
    case 'departure-handoff':
    case 'departure':
      if (onGround) return 'landed';
      if (flags.inboundRequested) return 'inbound';
      return phase === 'departure-handoff' && flags.departureCheckedIn ? 'departure' : phase;
    case 'inbound':
      if (onGround) return 'landed';
      return flags.landingCleared ? 'cleared-land' : phase;
    case 'cleared-land':
      return onGround ? 'landed' : phase;
    default:
      return phase;
  }
}

// Magnetic bearing and distance to LaGuardia's reference point, the world origin (x east, z south).
function lgaBearingDistance(pos) {
  const x = pos?.x ?? 0;
  const z = pos?.z ?? 0;
  const brgTrue = (Math.atan2(-x, z) * 180) / Math.PI;
  const brgMag = Math.round((((brgTrue - MAGNETIC_VARIATION_DEG) % 360) + 360) % 360) || 360;
  return { brg: String(brgMag).padStart(3, '0'), nm: Math.hypot(x, z) / NM_M };
}

// Pure "what next" hint for the HUD: { title, text }. `ctx` is { radioOn, com1, position }.
export function nextStepHint(phase, flags = {}, { radioOn = true, com1 = FREQ.tower, position } = {}) {
  if (!radioOn) return { title: 'Free flight', text: 'Radio is off. Explore, or switch it on in the ATC menu.' };
  const on = (freq) => Math.abs(Number(com1) - freq) < 0.005;
  const tower = FREQ.tower.toFixed(2);
  const call = (label, freq, name) => (on(freq) ? `ATC menu → ${label}.` : `Tune COM1 to ${name} ${freq.toFixed(2)}, then call.`);
  switch (phase) {
    case 'ground-holding':
      if (flags.readyCalled) return { title: 'Stand by', text: 'Wait for Tower to clear you for takeoff.' };
      return { title: 'Call Tower', text: call('Ready for departure', FREQ.tower, 'Tower') };
    case 'cleared-takeoff':
      if (!flags.takeoffCleared) return { title: 'Not cleared!', text: 'Abort, or climb out on runway heading and call Tower.' };
      return { title: 'Take off', text: 'Release the parking brake, full throttle, rotate at 55 kt.' };
    case 'airborne-tower':
      return { title: 'Climb out', text: 'Fly runway heading 310, climb to 1,500 ft. Tower will hand you off.' };
    case 'departure-handoff':
      if (!flags.inboundRequested) {
        return { title: 'Contact Departure', text: `Turn left heading 260. ${call('Check in', FREQ.departure, 'Departure')}` };
      }
      break;
    case 'departure':
      if (!flags.inboundRequested) {
        return {
          title: 'Explore',
          text: `Head for the Hudson at or below 1,500 ft. To land, tune Tower ${tower} and request a full stop.`,
        };
      }
      break;
    case 'inbound': {
      if (!flags.straightInIssued) return { title: 'Stand by', text: 'Wait for Tower’s landing instructions.' };
      if (flags.twoMileCalled) return { title: 'Stand by', text: 'Wait for your landing clearance.' };
      const { brg, nm } = lgaBearingDistance(position);
      const report = on(FREQ.tower) ? 'ATC menu → Two mile final' : `tune Tower ${tower} and report`;
      return {
        title: 'Straight-in Rwy 31',
        text: `LGA ${brg}° ${nm.toFixed(1)} NM. Line up on heading 310; at 2 NM out, ${report}.`,
      };
    }
    case 'cleared-land':
      return { title: 'Cleared to land', text: 'Flaps down, about 65 kt, keep the PAPI two white, two red.' };
    case 'landed':
      return { title: 'Landed', text: 'Exit at the next right taxiway, then explore as you like.' };
    default:
      break;
  }
  // Inbound requested from departure; nextPhase moves to 'inbound' on the next update.
  return { title: 'Stand by', text: 'Wait for Tower’s landing instructions.' };
}

const SPEAKER_GAIN = { tower: 1.0, ground: 0.95, departure: 1.05, atis: 0.8, pilot: 0.9, player: 1.0 };
const MAX_QUEUE = 10;
const CLIP_CACHE_MAX = 24;
const TAIL_S = 0.09;
const OPEN_LEAD_S = 0.05;

function rand(min, max) {
  return min + Math.random() * (max - min);
}

function clipUrl(id) {
  const base = import.meta.env?.BASE_URL ?? '/';
  return `${base}audio/atc/${id}.m4a`;
}

function softClipCurve(drive) {
  const n = 1024;
  const curve = new Float32Array(n);
  const norm = Math.tanh(drive);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    curve[i] = Math.tanh(drive * x) / norm;
  }
  return curve;
}

function makeNoiseBuffer(ctx, seconds) {
  const buf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * seconds), ctx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  return buf;
}

export function createAtc(audio, avionics) {
  const listeners = new Set();
  const flags = {
    takeoffCleared: false,
    readyCalled: false,
    departureCheckedIn: false,
    inboundRequested: false,
    straightInIssued: false,
    twoMileCalled: false,
    landingCleared: false,
  };
  let phase = 'ground-holding';
  let lastState = null;
  let now = 0;
  let volume = 1;
  let durations = {};

  const channels = new Map();
  for (const freq of [FREQ.tower, FREQ.ground, FREQ.departure]) {
    channels.set(freq, {
      freq,
      queue: [],
      current: null,
      lastEnd: -Infinity,
      readyAt: null,
      chatterAt: null,
      lastExchange: -1,
      lastAddressed: null,
    });
  }
  const atis = { freq: FREQ.atis, current: null, readyAt: 0, captioned: false };

  // ------------------------------------------------------------ durations and clips

  if (typeof window !== 'undefined' && typeof fetch === 'function') {
    const base = import.meta.env?.BASE_URL ?? '/';
    fetch(`${base}audio/atc/index.json`)
      .then((r) => (r.ok ? r.json() : {}))
      .then((json) => {
        durations = json && typeof json === 'object' ? json : {};
      })
      .catch(() => {});
  }

  function estimateDuration(line) {
    const words = line.text.split(/\s+/).length;
    return (words * 60) / line.rate + 0.4;
  }

  const clipCache = new Map();
  function loadClip(id) {
    if (!clipCache.has(id)) {
      let p;
      try {
        p = Promise.resolve(audio?.loadBuffer ? audio.loadBuffer(clipUrl(id)) : null).catch(() => null);
      } catch {
        p = Promise.resolve(null);
      }
      clipCache.set(id, p);
      if (clipCache.size > CLIP_CACHE_MAX) clipCache.delete(clipCache.keys().next().value);
    }
    return clipCache.get(id);
  }

  // ------------------------------------------------------------ radio chain

  let chain = null;
  let synthNoise = null;
  let carrier = null;

  function ensureChain() {
    if (chain) return chain;
    const ctx = audio?.ctx;
    if (!ctx || !audio.master) return null;
    const input = ctx.createGain();
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 350;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 2800;
    const peak = ctx.createBiquadFilter();
    peak.type = 'peaking';
    peak.frequency.value = 1800;
    peak.Q.value = 1.1;
    peak.gain.value = 6;
    const shaper = ctx.createWaveShaper();
    shaper.curve = softClipCurve(2);
    shaper.oversample = '2x';
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -22;
    comp.knee.value = 10;
    comp.ratio.value = 6;
    comp.attack.value = 0.004;
    comp.release.value = 0.15;
    const out = ctx.createGain();
    out.gain.value = 0.9 * volume;
    input.connect(hp);
    hp.connect(lp);
    lp.connect(peak);
    peak.connect(shaper);
    shaper.connect(comp);
    comp.connect(out);
    out.connect(audio.master);
    chain = { ctx, input, out };
    return chain;
  }

  // Noise source: the recorded static when the audio engine has it, else synthesized noise.
  function noiseSource() {
    const { ctx } = chain;
    const recorded = audio.staticBuffer;
    if (recorded && recorded.duration > 1) {
      return { buffer: recorded, real: true, offset: rand(0, recorded.duration - 0.5) };
    }
    if (!synthNoise) synthNoise = makeNoiseBuffer(ctx, 2);
    return { buffer: synthNoise, real: false, offset: rand(0, 1.5) };
  }

  function noiseBurst(t, dur, gainReal, gainSynth, decay) {
    const { ctx, input } = chain;
    const n = noiseSource();
    const src = ctx.createBufferSource();
    src.buffer = n.buffer;
    const g = ctx.createGain();
    const level = n.real ? gainReal : gainSynth;
    g.gain.setValueAtTime(level, t);
    if (decay) g.gain.exponentialRampToValueAtTime(level * 0.1, t + dur);
    src.connect(g);
    g.connect(input);
    src.start(t, n.offset, dur);
    return src;
  }

  function carrierUp(t) {
    if (carrier) return;
    const { ctx, input } = chain;
    const n = noiseSource();
    const src = ctx.createBufferSource();
    src.buffer = n.buffer;
    src.loop = true;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 1600;
    bp.Q.value = 0.4;
    const g = ctx.createGain();
    g.gain.value = 0; // intrinsic value, so a cancelled fade-in leaves the hiss silent rather than at full gain
    g.gain.setTargetAtTime(n.real ? 0.0016 : 0.0013, t, 0.01); // about -56 dB / -58 dB: barely audible under the words
    src.connect(bp);
    bp.connect(g);
    g.connect(input);
    src.start(t, n.offset);
    carrier = { src, g };
  }

  function carrierDown(t) {
    if (!carrier) return;
    const c = carrier;
    carrier = null;
    const { ctx } = chain;
    const at = Math.max(t, ctx.currentTime);
    // Cancel only what comes after the fade-out: carrierUp's fade-in is scheduled for the same
    // instant when a clip starts, and cancelling it would leave the gain at its default of 1.
    c.g.gain.cancelScheduledValues(at + 1e-4);
    c.g.gain.setTargetAtTime(0, at, 0.01);
    try {
      c.src.stop(at + 0.1);
    } catch {
      /* already stopped */
    }
  }

  // ------------------------------------------------------------ transmissions

  function isTuned(freq) {
    if (!avionics?.radioOn) return false;
    return Math.abs((avionics?.com1?.active ?? 0) - freq) < 0.002;
  }

  function emitCaption(line) {
    const caption = { speaker: line.speaker, freqLabel: freqLabel(line.freq), text: line.caption };
    for (const cb of listeners) {
      try {
        cb(caption);
      } catch (err) {
        console.error('ATC caption listener failed', err);
      }
    }
  }

  function speakFallback(cur) {
    const synth = globalThis.speechSynthesis;
    const Utter = globalThis.SpeechSynthesisUtterance;
    if (!synth || !Utter) return;
    const u = new Utter(cur.line.text);
    u.rate = 1.15;
    u.volume = volume;
    cur.speech = true;
    synth.speak(u);
  }

  function startSource(cur, buf) {
    const c = ensureChain();
    if (!c) {
      speakFallback(cur);
      return;
    }
    const { ctx, input } = c;
    const t0 = ctx.currentTime + OPEN_LEAD_S;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const g = ctx.createGain();
    g.gain.value = (SPEAKER_GAIN[cur.line.speaker] ?? 1) * rand(0.94, 1.06);
    src.connect(g);
    g.connect(input);
    carrierUp(ctx.currentTime);
    cur.open = noiseBurst(ctx.currentTime, 0.015, 0.012, 0.018, false);
    src.start(t0);
    cur.src = src;
    cur.tail = noiseBurst(t0 + buf.duration, TAIL_S, 0.02, 0.03, true);
    carrierDown(t0 + buf.duration + TAIL_S);
    cur.endsAt = now + OPEN_LEAD_S + buf.duration + TAIL_S;
  }

  function playAudio(cur) {
    if (!audio?.ctx) {
      speakFallback(cur);
      return;
    }
    loadClip(cur.line.id).then((buf) => {
      if (cur.ended || !cur.audible) return;
      if (!buf) speakFallback(cur);
      else startSource(cur, buf);
    });
  }

  function stopAudio(cur) {
    for (const node of [cur.src, cur.open, cur.tail]) {
      try {
        node?.stop();
      } catch {
        /* not started or already stopped */
      }
    }
    cur.src = cur.open = cur.tail = null;
    if (cur.speech) globalThis.speechSynthesis?.cancel();
    if (chain) carrierDown(0);
  }

  function begin(ch, item, withCaption = true) {
    const line = LINE_BY_ID.get(item.id);
    if (!line) return null;
    const cur = {
      item,
      line,
      audible: isTuned(ch.freq),
      ended: false,
      endsAt: now + (durations[item.id] ?? estimateDuration(line)) + TAIL_S,
      src: null,
      open: null,
      tail: null,
      speech: false,
    };
    ch.current = cur;
    item.onStart?.();
    if (item.addressed) ch.lastAddressed = item.id;
    if (cur.audible) {
      if (withCaption) emitCaption(line);
      playAudio(cur);
    }
    return cur;
  }

  function finish(ch) {
    const cur = ch.current;
    cur.ended = true;
    ch.current = null;
    ch.lastEnd = now;
    if (cur.item.next) ch.queue.unshift({ ...cur.item.next, priority: true }); // nothing cuts into an exchange
  }

  // Links entries into one contiguous exchange: each item's `next` plays right after it.
  function chainItems(entries, followGap = [0.8, 3]) {
    let head = null;
    for (let i = entries.length - 1; i >= 0; i--) {
      const e = typeof entries[i] === 'string' ? { id: entries[i] } : entries[i];
      head = { ...e, gap: i === 0 ? [0.8, 3] : followGap, next: head };
    }
    return head;
  }

  // Exchanges with the player jump ahead of queued traffic chatter (in order among themselves);
  // the transmission on the air and the rest of its exchange still finish first.
  function enqueue(ch, item, droppable = false, priority = false) {
    if (!item) return;
    if (droppable && ch.queue.length >= MAX_QUEUE) return;
    if (!priority) {
      ch.queue.push(item);
      return;
    }
    item.priority = true;
    const at = ch.queue.findIndex((q) => !q.priority);
    if (at === -1) ch.queue.push(item);
    else ch.queue.splice(at, 0, item);
  }

  function updateChannel(ch) {
    if (ch.current) {
      if (ch.current.audible && !isTuned(ch.freq)) {
        stopAudio(ch.current);
        ch.current.audible = false;
      }
      if (now >= ch.current.endsAt) finish(ch);
    }
    if (!ch.current && ch.queue.length) {
      if (ch.readyAt === null) {
        const [min, max] = ch.queue[0].gap ?? [0.8, 3];
        ch.readyAt = ch.lastEnd + rand(min, max);
      }
      if (now >= ch.readyAt) {
        ch.readyAt = null;
        begin(ch, ch.queue.shift());
      }
    }
  }

  function updateChatter(ch, exchanges) {
    if (ch.current || ch.queue.length) {
      ch.chatterAt = null;
      return;
    }
    if (ch.chatterAt === null) ch.chatterAt = now + rand(6, 20);
    if (now < ch.chatterAt) return;
    ch.chatterAt = null;
    let i = Math.floor(Math.random() * exchanges.length);
    if (i === ch.lastExchange) i = (i + 1) % exchanges.length;
    ch.lastExchange = i;
    enqueue(ch, chainItems(exchanges[i]));
  }

  function updateAtis() {
    if (!isTuned(FREQ.atis)) {
      if (atis.current) {
        stopAudio(atis.current);
        atis.current = null;
      }
      atis.captioned = false;
      atis.readyAt = now;
      return;
    }
    if (atis.current && now >= atis.current.endsAt) {
      atis.current.ended = true;
      atis.current = null;
      atis.readyAt = now + rand(0.8, 1.5);
    }
    if (!atis.current && now >= atis.readyAt) {
      atis.current = begin(atis, { id: 'atis-kilo' }, !atis.captioned);
      atis.captioned = true;
    }
  }

  // ------------------------------------------------------------ phases

  function onPhaseChange(from, to) {
    const tower = channels.get(FREQ.tower);
    if (to === 'cleared-takeoff' && from === 'ground-holding' && !flags.takeoffCleared) {
      enqueue(tower, chainItems(['tw-no-clearance', 'pl-no-clearance-rb'], [0.8, 1.5]), false, true);
    } else if (to === 'departure-handoff') {
      enqueue(tower, chainItems(['tw-handoff', 'pl-handoff-rb'], [0.8, 1.5]), false, true);
    } else if (to === 'landed') {
      enqueue(tower, chainItems(['tw-after-landing', 'pl-after-landing-rb'], [0.8, 1.5]), false, true);
    }
  }

  function advance() {
    if (!lastState) return;
    for (let i = 0; i < PHASES.length; i++) {
      const next = nextPhase(phase, lastState, flags);
      if (next === phase) break;
      const from = phase;
      phase = next;
      onPhaseChange(from, next);
    }
  }

  // ------------------------------------------------------------ public API

  function update(state, dt) {
    now += Math.min(Math.max(dt || 0, 0), 1);
    lastState = state;
    advance();
    for (const ch of channels.values()) updateChannel(ch);
    updateChatter(channels.get(FREQ.ground), GROUND_EXCHANGES);
    updateChatter(channels.get(FREQ.departure), DEPARTURE_EXCHANGES);
    updateAtis();
  }

  function trafficEvent({ type, callsign } = {}) {
    if (!CALLSIGNS[callsign]) return;
    const ids = trafficLineIds(callsign);
    const tower = channels.get(FREQ.tower);
    const ground = channels.get(FREQ.ground);
    switch (type) {
      case 'checkin':
        enqueue(tower, chainItems([ids.checkin, ids.clearance, ids.clearanceRb]), true);
        break;
      case 'touchdown':
        enqueue(tower, chainItems([ids.touchdown, ids.touchdownRb]), true);
        break;
      case 'clear-of-runway':
        enqueue(ground, chainItems([ids.ground, ids.groundReply]), true);
        break;
      default:
        break; // 'short-final' is unused: the clearance already covers it
    }
  }

  const CALLS = {
    'ready-for-departure': { label: 'Ready for departure, runway 31, VFR to the Hudson, with Kilo', freq: FREQ.tower },
    'radio-check': { label: 'Radio check', freq: FREQ.tower },
    'request-full-stop': { label: 'Request full stop landing', freq: FREQ.tower },
    'two-mile-final': { label: 'Two mile final', freq: FREQ.tower },
    'departure-checkin': { label: 'Check in with Departure, 1,500', freq: FREQ.departure },
    'say-again': { label: 'Say again', freq: null },
  };

  function playerCalls() {
    const out = [];
    const add = (id) => out.push({ id, label: CALLS[id].label });
    if (isTuned(FREQ.tower)) {
      if (phase === 'ground-holding' && !flags.readyCalled) add('ready-for-departure');
      if ((phase === 'departure-handoff' || phase === 'departure') && !flags.inboundRequested) add('request-full-stop');
      if (phase === 'inbound' && flags.straightInIssued && !flags.twoMileCalled) add('two-mile-final');
      add('radio-check');
      if (channels.get(FREQ.tower).lastAddressed) add('say-again');
    } else if (isTuned(FREQ.departure)) {
      if (phase === 'departure-handoff' && !flags.departureCheckedIn) add('departure-checkin');
      if (channels.get(FREQ.departure).lastAddressed) add('say-again');
    }
    return out;
  }

  function sayPlayer(callId) {
    if (!playerCalls().some((c) => c.id === callId)) return false;
    const ch = channels.get(isTuned(FREQ.departure) ? FREQ.departure : FREQ.tower);
    const reply = (id, onStart) => ({ id, onStart, addressed: true });
    const reply2 = [0.8, 1.5];
    let items;
    switch (callId) {
      case 'ready-for-departure':
        flags.readyCalled = true;
        items = [
          'pl-ready',
          reply('tw-takeoff-clear', () => {
            flags.takeoffCleared = true;
          }),
          'pl-ready-rb',
        ];
        break;
      case 'radio-check':
        items = ['pl-radio-check', reply('tw-radio-check')];
        break;
      case 'request-full-stop':
        flags.inboundRequested = true;
        items = [
          'pl-return-request',
          reply('tw-straight-in', () => {
            flags.straightInIssued = true;
          }),
          'pl-straight-in-rb',
        ];
        break;
      case 'two-mile-final':
        flags.twoMileCalled = true;
        items = [
          'pl-two-mile',
          reply('tw-cleared-land', () => {
            flags.landingCleared = true;
          }),
          'pl-cleared-land-rb',
        ];
        break;
      case 'departure-checkin':
        flags.departureCheckedIn = true;
        items = [
          'pl-dep-checkin',
          reply('dp-radar-contact', () => {
            avionics.xpdr.code = SQUAWK_CODE;
          }),
          'pl-radar-rb',
        ];
        break;
      case 'say-again':
        items = [ch.freq === FREQ.departure ? 'pl-say-again-dep' : 'pl-say-again-twr', reply(ch.lastAddressed)];
        break;
      default:
        return false;
    }
    enqueue(ch, chainItems(items, reply2), false, true);
    advance();
    return true;
  }

  return {
    update,
    trafficEvent,
    playerCalls,
    sayPlayer,
    onCaption(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    setVolume(v) {
      volume = Math.min(Math.max(Number(v) || 0, 0), 1);
      if (chain) chain.out.gain.value = 0.9 * volume;
    },
    get phase() {
      return phase;
    },
    hint() {
      return nextStepHint(phase, flags, {
        radioOn: avionics.radioOn,
        com1: avionics.com1.active,
        position: lastState?.position,
      });
    },
  };
}
