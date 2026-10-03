import { describe, it, expect } from 'vitest';
import {
  LINES,
  FREQ,
  CALLSIGNS,
  SPEAKERS,
  GROUND_EXCHANGES,
  DEPARTURE_EXCHANGES,
  createAvionics,
  trafficLineIds,
} from '../src/audio/atcScript.js';
import { createAtc, nextPhase, nextStepHint } from '../src/audio/atc.js';

const fakeAudio = { ctx: null, master: null, staticBuffer: null, loadBuffer: async () => null };

function flightState(over = {}) {
  return {
    onGround: true,
    position: { x: 0, z: 0 },
    out: { groundSpeedKt: 0, aglFt: 0 },
    ...over,
  };
}

describe('atcScript', () => {
  it('has unique line ids', () => {
    const ids = LINES.map((l) => l.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('references only known frequencies and speakers, and fills every field', () => {
    const freqs = Object.values(FREQ);
    for (const l of LINES) {
      expect(freqs, l.id).toContain(l.freq);
      expect(SPEAKERS, l.id).toContain(l.speaker);
      expect(l.voice, l.id).toBeTruthy();
      expect(l.text.length, l.id).toBeGreaterThan(0);
      expect(l.caption.length, l.id).toBeGreaterThan(0);
    }
  });

  it('has check-in, clearance and touchdown lines for every traffic callsign', () => {
    const ids = new Set(LINES.map((l) => l.id));
    for (const cs of Object.keys(CALLSIGNS)) {
      const t = trafficLineIds(cs);
      for (const key of ['checkin', 'clearance', 'clearanceRb', 'touchdown', 'touchdownRb']) {
        expect(ids.has(t[key]), `${cs} ${key}`).toBe(true);
      }
    }
  });

  it('has the background exchange counts from the script', () => {
    expect(GROUND_EXCHANGES.length).toBeGreaterThanOrEqual(10);
    expect(GROUND_EXCHANGES.length).toBeLessThanOrEqual(14);
    const depLines = DEPARTURE_EXCHANGES.flat().length;
    expect(depLines).toBeGreaterThanOrEqual(12);
    expect(depLines).toBeLessThanOrEqual(16);
  });

  it('creates the initial avionics', () => {
    expect(createAvionics()).toEqual({
      radioOn: true,
      com1: { active: 118.7, standby: 127.05 },
      nav1: { active: 113.1, standby: 115.9 },
      xpdr: { code: '1200', mode: 'ALT' },
      kollsmanInHg: 30.12,
      headingBug: 310,
      obsDeg: 310,
    });
  });
});

describe('nextPhase', () => {
  it('holds on the ground until cleared', () => {
    expect(nextPhase('ground-holding', flightState(), {})).toBe('ground-holding');
    expect(nextPhase('ground-holding', flightState(), { takeoffCleared: true })).toBe('cleared-takeoff');
  });

  it('moves on when a takeoff roll starts without clearance', () => {
    const rolling = flightState({ out: { groundSpeedKt: 35, aglFt: 0 } });
    expect(nextPhase('ground-holding', rolling, {})).toBe('cleared-takeoff');
    expect(nextPhase('ground-holding', flightState({ out: { groundSpeedKt: 25, aglFt: 0 } }), {})).toBe('ground-holding');
  });

  it('follows takeoff, handoff, departure, inbound, landing', () => {
    const up = (agl, x = 0) => flightState({ onGround: false, position: { x, z: 0 }, out: { groundSpeedKt: 80, aglFt: agl } });
    expect(nextPhase('cleared-takeoff', flightState(), { takeoffCleared: true })).toBe('cleared-takeoff');
    expect(nextPhase('cleared-takeoff', up(50), {})).toBe('airborne-tower');
    expect(nextPhase('airborne-tower', up(500), {})).toBe('airborne-tower');
    expect(nextPhase('airborne-tower', up(700), {})).toBe('departure-handoff');
    expect(nextPhase('airborne-tower', up(300, 4000), {})).toBe('departure-handoff');
    expect(nextPhase('departure-handoff', up(1500), {})).toBe('departure-handoff');
    expect(nextPhase('departure-handoff', up(1500), { departureCheckedIn: true })).toBe('departure');
    expect(nextPhase('departure', up(1500), { departureCheckedIn: true })).toBe('departure');
    expect(nextPhase('departure', up(1500), { inboundRequested: true })).toBe('inbound');
    expect(nextPhase('inbound', up(1000), { inboundRequested: true })).toBe('inbound');
    expect(nextPhase('inbound', up(1000), { landingCleared: true })).toBe('cleared-land');
    expect(nextPhase('cleared-land', up(100), { landingCleared: true })).toBe('cleared-land');
    expect(nextPhase('cleared-land', flightState(), { landingCleared: true })).toBe('landed');
    expect(nextPhase('landed', flightState(), {})).toBe('landed');
  });
});

describe('nextStepHint', () => {
  it('walks the player through the flight', () => {
    const tower = { com1: 118.7 };
    expect(nextStepHint('ground-holding', {}, tower).text).toContain('Ready for departure');
    expect(nextStepHint('ground-holding', { readyCalled: true }, tower).title).toBe('Stand by');
    expect(nextStepHint('cleared-takeoff', { takeoffCleared: true }, tower).text).toContain('rotate at 55 kt');
    expect(nextStepHint('airborne-tower', { takeoffCleared: true }, tower).text).toContain('heading 310');
    expect(nextStepHint('departure-handoff', {}, tower).text).toMatch(/heading 260.*Departure 120\.40/);
    expect(nextStepHint('departure-handoff', {}, { com1: 120.4 }).text).toContain('Check in');
    expect(nextStepHint('departure', { departureCheckedIn: true }, { com1: 120.4 }).title).toBe('Explore');
    expect(nextStepHint('cleared-land', { landingCleared: true }, tower).title).toBe('Cleared to land');
    expect(nextStepHint('landed', {}, tower).title).toBe('Landed');
  });

  it('tells the player to tune Tower when COM1 is elsewhere', () => {
    expect(nextStepHint('ground-holding', {}, { com1: 127.05 }).text).toContain('Tune COM1 to Tower 118.70');
  });

  it('gives the bearing and distance to LaGuardia on the straight-in', () => {
    // 5 NM due south of the field: fly north, 000° true = 013° magnetic.
    const flags = { inboundRequested: true, straightInIssued: true };
    const h = nextStepHint('inbound', flags, { com1: 118.7, position: { x: 0, z: 5 * 1852 } });
    expect(h.text).toContain('LGA 013° 5.0 NM');
    expect(h.text).toContain('Two mile final');
    expect(nextStepHint('inbound', { ...flags, twoMileCalled: true }, { com1: 118.7 }).title).toBe('Stand by');
  });

  it('suggests free flight while the radio is off', () => {
    expect(nextStepHint('ground-holding', {}, { radioOn: false }).title).toBe('Free flight');
  });

  it('is exposed on createAtc and follows the phase', () => {
    const avionics = createAvionics();
    avionics.radioOn = true;
    const atc = createAtc(fakeAudio, avionics);
    expect(atc.hint().title).toBe('Call Tower');
    atc.sayPlayer('ready-for-departure');
    expect(atc.hint().title).toBe('Stand by');
  });
});

describe('createAtc', () => {
  it('offers the ready-for-departure call on tower in the initial phase', () => {
    const avionics = createAvionics();
    avionics.radioOn = true;
    const atc = createAtc(fakeAudio, avionics);
    expect(atc.phase).toBe('ground-holding');
    expect(atc.playerCalls().map((c) => c.id)).toContain('ready-for-departure');
  });

  it('does not offer the departure check-in on 120.4 before the handoff', () => {
    const avionics = createAvionics();
    avionics.radioOn = true;
    avionics.com1.active = 120.4;
    const atc = createAtc(fakeAudio, avionics);
    expect(atc.playerCalls().map((c) => c.id)).not.toContain('departure-checkin');
  });

  it('offers no calls on the ATIS frequency', () => {
    const avionics = createAvionics();
    avionics.radioOn = true;
    avionics.com1.active = 127.05;
    expect(createAtc(fakeAudio, avionics).playerCalls()).toEqual([]);
  });

  it('plays the clearance exchange and captions it only while tuned', () => {
    const avionics = createAvionics();
    avionics.radioOn = true;
    const atc = createAtc(fakeAudio, avionics);
    const captions = [];
    atc.onCaption((c) => captions.push(c));
    expect(atc.sayPlayer('departure-checkin')).toBe(false);
    expect(atc.sayPlayer('ready-for-departure')).toBe(true);
    const state = flightState();
    for (let t = 0; t < 60; t += 0.1) atc.update(state, 0.1);
    expect(captions.map((c) => c.text)).toEqual([
      expect.stringContaining('ready for departure'),
      expect.stringContaining('cleared for takeoff'),
      expect.stringContaining('Cleared for takeoff'),
    ]);
    expect(captions[0].freqLabel).toContain('118.70');
    expect(atc.phase).toBe('cleared-takeoff');
  });

  it('answers the player before queued traffic chatter', () => {
    const avionics = createAvionics();
    avionics.radioOn = true;
    const atc = createAtc(fakeAudio, avionics);
    const texts = [];
    atc.onCaption((c) => texts.push(c.text));
    atc.trafficEvent({ type: 'checkin', callsign: 'DAL1287', runway: '22' });
    atc.trafficEvent({ type: 'checkin', callsign: 'AAL342', runway: '22' });
    atc.sayPlayer('ready-for-departure');
    for (let t = 0; t < 120; t += 0.1) atc.update(flightState(), 0.1);
    const clearance = texts.findIndex((t) => t.includes('cleared for takeoff'));
    const american = texts.findIndex((t) => t.includes('American 342'));
    expect(clearance).toBeGreaterThan(-1);
    expect(american).toBeGreaterThan(-1);
    expect(clearance).toBeLessThan(american);
  });

  it('runs the departure flow: handoff, check-in and squawk', () => {
    const avionics = createAvionics();
    avionics.radioOn = true;
    const atc = createAtc(fakeAudio, avionics);
    const texts = [];
    atc.onCaption((c) => texts.push(c.text));
    atc.sayPlayer('ready-for-departure');
    const run = (state, seconds) => {
      for (let t = 0; t < seconds; t += 0.1) atc.update(state, 0.1);
    };
    run(flightState(), 40);
    run(flightState({ onGround: false, out: { groundSpeedKt: 80, aglFt: 100 } }), 1);
    run(flightState({ onGround: false, out: { groundSpeedKt: 90, aglFt: 800 } }), 40);
    expect(atc.phase).toBe('departure-handoff');
    expect(texts.some((t) => t.includes('contact New York Departure 120.4'))).toBe(true);
    avionics.com1.active = 120.4;
    expect(atc.playerCalls().map((c) => c.id)).toContain('departure-checkin');
    atc.sayPlayer('departure-checkin');
    run(flightState({ onGround: false, out: { groundSpeedKt: 90, aglFt: 1500 } }), 60);
    expect(avionics.xpdr.code).toBe('4521');
    expect(atc.phase).toBe('departure');
  });

  it('scolds a takeoff roll without clearance', () => {
    const avionics = createAvionics();
    avionics.radioOn = true;
    const atc = createAtc(fakeAudio, avionics);
    const texts = [];
    atc.onCaption((c) => texts.push(c.text));
    const rolling = flightState({ out: { groundSpeedKt: 40, aglFt: 0 } });
    for (let t = 0; t < 30; t += 0.1) atc.update(rolling, 0.1);
    expect(texts.some((t) => t.includes('not cleared for takeoff'))).toBe(true);
  });

  it('keeps other frequencies silent', () => {
    const avionics = createAvionics();
    avionics.radioOn = true;
    avionics.com1.active = 121.7;
    const atc = createAtc(fakeAudio, avionics);
    const texts = [];
    atc.onCaption((c) => texts.push(c.text));
    atc.trafficEvent({ type: 'checkin', callsign: 'DAL1287', runway: '22' });
    for (let t = 0; t < 40; t += 0.1) atc.update(flightState(), 0.1);
    expect(texts.some((t) => t.includes('Delta 1287'))).toBe(false);
  });

  it('stays silent and offers no calls while the radio is off', () => {
    const avionics = createAvionics();
    avionics.radioOn = false;
    const atc = createAtc(fakeAudio, avionics);
    const texts = [];
    atc.onCaption((c) => texts.push(c.text));
    atc.trafficEvent({ type: 'checkin', callsign: 'DAL1287', runway: '22' });
    for (let t = 0; t < 40; t += 0.1) atc.update(flightState(), 0.1);
    expect(texts).toEqual([]);
    expect(atc.playerCalls()).toEqual([]);
    expect(atc.sayPlayer('ready-for-departure')).toBe(false);

    avionics.radioOn = true;
    expect(atc.playerCalls().map((c) => c.id)).toContain('ready-for-departure');
    atc.trafficEvent({ type: 'checkin', callsign: 'AAL342', runway: '22' });
    for (let t = 0; t < 60; t += 0.1) atc.update(flightState(), 0.1);
    expect(texts.length).toBeGreaterThan(0);

    avionics.radioOn = false;
    atc.update(flightState(), 0.1);
    const heard = texts.length;
    atc.trafficEvent({ type: 'checkin', callsign: 'JBU619', runway: '22' });
    for (let t = 0; t < 60; t += 0.1) atc.update(flightState(), 0.1);
    expect(texts.length).toBe(heard);
  });
});

// Just enough of the Web Audio API to follow the gain automation the radio chain schedules.
function fakeParam(value = 1) {
  const events = [];
  return {
    value,
    setValueAtTime(v, t) {
      events.push({ kind: 'set', v, t });
    },
    setTargetAtTime(v, t, c) {
      events.push({ kind: 'target', v, t, c });
    },
    exponentialRampToValueAtTime(v, t) {
      events.push({ kind: 'set', v, t });
    },
    cancelScheduledValues(t) {
      for (let i = events.length - 1; i >= 0; i--) if (events[i].t >= t) events.splice(i, 1);
    },
    // Value at `time`: walks the events in time order from the intrinsic value.
    at(time) {
      const due = events.filter((e) => e.t <= time).sort((a, b) => a.t - b.t);
      let v = this.value;
      due.forEach((e, i) => {
        if (e.kind === 'set') v = e.v;
        else v = e.v + (v - e.v) * Math.exp(-(Math.min(due[i + 1]?.t ?? time, time) - e.t) / e.c);
      });
      return v;
    },
    events,
  };
}

function fakeAudioContext() {
  const node = (extra) => ({
    outs: [],
    connect(n) {
      this.outs.push(n);
      return n;
    },
    disconnect() {},
    ...extra,
  });
  const sources = [];
  const ctx = {
    currentTime: 0,
    sampleRate: 48000,
    createGain: () => node({ gain: fakeParam(1) }),
    createBiquadFilter: () => node({ frequency: fakeParam(350), Q: fakeParam(1), gain: fakeParam(0) }),
    createWaveShaper: () => node({}),
    createDynamicsCompressor: () =>
      node({ threshold: fakeParam(), knee: fakeParam(), ratio: fakeParam(), attack: fakeParam(), release: fakeParam() }),
    createBufferSource() {
      const src = node({ start() {}, stop() {} });
      sources.push(src);
      return src;
    },
    createBuffer: (ch, length) => ({ duration: length / 48000, getChannelData: () => new Float32Array(length) }),
  };
  return { ctx, sources };
}

describe('radio static', () => {
  it('keeps the carrier hiss faint for the whole transmission and silent afterwards', async () => {
    const { ctx, sources } = fakeAudioContext();
    const audio = {
      ctx,
      master: { connect: () => {} },
      staticBuffer: { duration: 30 },
      loadBuffer: async () => ({ duration: 2 }),
    };
    const avionics = createAvionics();
    avionics.radioOn = true;
    const atc = createAtc(audio, avionics);
    atc.sayPlayer('radio-check');
    atc.update(flightState(), 0.1);
    await new Promise((r) => setTimeout(r, 0)); // let the clip "load"
    // The carrier hiss is the looping static source: source -> bandpass -> gain.
    const hiss = sources.find((src) => src.loop);
    expect(hiss).toBeDefined();
    const carrier = hiss.outs[0].outs[0];
    for (const t of [0.5, 1, 1.5, 2]) expect(carrier.gain.at(t)).toBeLessThan(0.01);
    expect(carrier.gain.at(4)).toBeLessThan(0.001);
  });
});
