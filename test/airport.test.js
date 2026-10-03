import { describe, expect, it } from 'vitest';
import { Box3, Vector3 } from 'three';
import { bearingDeg, createAirport, pointInRunway, runwayEnd } from '../src/world/airport.js';
import { project } from '../src/world/geo.js';
import { createAirliner, createTraffic, CALLSIGNS } from '../src/world/traffic.js';

const pt = (lat, lon) => {
  const p = project(lat, lon);
  return [p.x, p.z];
};
const rwy422 = { ref: '4/22', width: 45.7, ends: [pt(40.7697, -73.8847), pt(40.7853, -73.8694)] };
const rwy1331 = { ref: '13/31', width: 45.7, ends: [pt(40.7823, -73.8794), pt(40.772, -73.8579)] };

describe('bearingDeg', () => {
  it('uses -Z as north and measures clockwise', () => {
    expect(bearingDeg({ x: 0, z: 0 }, { x: 0, z: -100 })).toBeCloseTo(0);
    expect(bearingDeg({ x: 0, z: 0 }, { x: 100, z: 0 })).toBeCloseTo(90);
    expect(bearingDeg({ x: 0, z: 0 }, { x: 0, z: 100 })).toBeCloseTo(180);
    expect(bearingDeg([0, 0], [-100, 0])).toBeCloseTo(270);
  });
});

describe('runwayEnd', () => {
  it('puts the 31 threshold at the south-east end, facing north-west', () => {
    const e = runwayEnd(rwy1331, '31');
    expect(e.x).toBeCloseTo(rwy1331.ends[1][0]);
    expect(e.z).toBeCloseTo(rwy1331.ends[1][1]);
    // The fallback coordinates give a 302 deg runway axis (design heading 297 true).
    expect(e.headingTrueDeg).toBeGreaterThan(293);
    expect(e.headingTrueDeg).toBeLessThan(306);
  });

  it('puts the 22 threshold at the north-east end, facing south-west', () => {
    const e = runwayEnd(rwy422, '22');
    expect(e.x).toBeCloseTo(rwy422.ends[1][0]);
    expect(e.z).toBeCloseTo(rwy422.ends[1][1]);
    expect(e.headingTrueDeg).toBeGreaterThan(205);
    expect(e.headingTrueDeg).toBeLessThan(220);
  });

  it('returns the opposite end for the reciprocal designator', () => {
    const a = runwayEnd(rwy422, '4');
    const b = runwayEnd(rwy422, '22');
    expect(a.index).toBe(0);
    expect(b.index).toBe(1);
    expect(Math.abs(a.headingTrueDeg - b.headingTrueDeg)).toBeCloseTo(180, 0);
  });
});

describe('pointInRunway', () => {
  it('is true at the midpoint and false 100 m to the side', () => {
    const [a, b] = rwy422.ends;
    const mid = { x: (a[0] + b[0]) / 2, z: (a[1] + b[1]) / 2 };
    expect(pointInRunway(rwy422, mid.x, mid.z)).toBe(true);
    const h = (bearingDeg(a, b) * Math.PI) / 180;
    const side = { x: mid.x + 100 * Math.cos(h), z: mid.z + 100 * Math.sin(h) };
    expect(pointInRunway(rwy422, side.x, side.z)).toBe(false);
  });
});

describe('createAirport', () => {
  it('builds from the fallback data in Node without a canvas', () => {
    const airport = createAirport(null, { quality: 'low' });
    expect(airport.object.children.length).toBeGreaterThan(0);
    expect(airport.runways.map((r) => r.ref)).toEqual(['4/22', '13/31']);
    const sp = airport.startPosition;
    expect(airport.runwayAt(sp.x, sp.z)).toBe('13/31');
    expect(airport.isPaved(sp.x, sp.z)).toBe(true);
    expect(airport.isPaved(sp.x + 5000, sp.z)).toBe(false);
    const e = runwayEnd(rwy1331, '31');
    expect(Math.hypot(sp.x - e.x, sp.z - e.z)).toBeCloseTo(40, 0);
    expect(sp.headingTrueDeg).toBeCloseTo(e.headingTrueDeg, 3);
  });

  it('accepts runway data, taxiways, aprons and terminals', () => {
    const json = {
      runways: [{ ref: '4/22', width: 45.7, ends: [[-1000, 0], [1000, 0]] }, { ref: '13/31', width: 45.7, ends: [[0, -800], [900, 600]] }],
      taxiways: [{ ref: 'A', width: 23, points: [[-500, 60], [500, 60]] }],
      aprons: [[[0, 100], [300, 100], [300, 300], [0, 300]]],
      terminals: [{ height: 14, ring: [[50, 300], [250, 300], [250, 340], [50, 340]] }],
    };
    const airport = createAirport(json, { quality: 'low', terrain: { isWater: () => false } });
    expect(airport.isPaved(100, 60)).toBe(true);
    expect(airport.isPaved(100, 200)).toBe(true);
    expect(airport.isPaved(100, 40)).toBe(false);
    expect(airport.runwayAt(0, 0)).toBe('4/22');
    expect(airport.runwayAt(100, 60)).toBe(null);
    airport.update({ getWorldPosition: (v) => v.set(0, 50, 0) }, 1);
  });
});

describe('traffic', () => {
  it('builds an airliner about 38 m long and 35 m across', () => {
    const plane = createAirliner({ livery: 'AAL' });
    plane.updateMatrixWorld(true);
    const size = new Box3().setFromObject(plane).getSize(new Vector3());
    expect(size.z).toBeGreaterThan(36);
    expect(size.z).toBeLessThan(40);
    expect(size.x).toBeGreaterThan(32);
    expect(size.x).toBeLessThan(37);
    expect(typeof plane.userData.setGear).toBe('function');
  });

  it('lands the scripted arrivals and reports events in order', () => {
    const airport = createAirport(null, { quality: 'low' });
    const events = [];
    const traffic = createTraffic(airport, { onEvent: (e) => events.push(e), random: () => 0.5 });
    for (let i = 0; i < 200 * 20; i++) traffic.update(0.05);
    expect(events.every((e) => e.runway === '22' && CALLSIGNS.includes(e.callsign))).toBe(true);
    const order = ['checkin', 'short-final', 'touchdown', 'clear-of-runway'];
    const byCallsign = new Map();
    for (const e of events) byCallsign.set(e.callsign, [...(byCallsign.get(e.callsign) ?? []), e.type]);
    // A callsign can fly again after it lands, so check order per flight (each check-in starts one).
    for (const types of byCallsign.values()) {
      const flights = [[]];
      for (const t of types) {
        if (t === 'checkin' && flights.at(-1).length) flights.push([]);
        flights.at(-1).push(order.indexOf(t));
      }
      for (const idx of flights) expect(idx).toEqual([...idx].sort((a, b) => a - b));
    }
    expect(events.map((e) => e.type)).toContain('touchdown');
    expect(events.map((e) => e.type)).toContain('clear-of-runway');
    const ids = traffic.aircraft().map((a) => a.callsign);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
