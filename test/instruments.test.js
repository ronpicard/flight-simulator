import { describe, expect, it } from 'vitest';
import {
  altAngles,
  asiAngle,
  tachAngle,
  vorRadialAndDeviation,
  vsiAngle,
} from '../src/cockpit/instruments.js';
import { project } from '../src/world/geo.js';

const DEG = Math.PI / 180;
const VOR = project(40.78389, -73.86817);

describe('asiAngle', () => {
  it('is strictly monotonic over the dial range', () => {
    let prev = -Infinity;
    for (let kt = 0; kt <= 180; kt += 5) {
      const a = asiAngle(kt);
      expect(a).toBeGreaterThan(prev);
      prev = a;
    }
  });

  it('puts the red line well beyond 120 kt', () => {
    expect(asiAngle(163)).toBeGreaterThan(asiAngle(120));
  });

  it('sweeps roughly 300 degrees in total and compresses 0..40 kt', () => {
    const sweep = (asiAngle(180) - asiAngle(0)) / DEG;
    expect(sweep).toBeGreaterThan(290);
    expect(sweep).toBeLessThan(320);
    expect((asiAngle(40) - asiAngle(0)) / DEG).toBeLessThan((asiAngle(80) - asiAngle(40)) / DEG);
  });
});

describe('altAngles', () => {
  it('moves the thousands pointer 36 degrees per 1000 ft', () => {
    expect(altAngles(1000).thousands / DEG).toBeCloseTo(36, 6);
  });

  it('moves the hundreds pointer to 90 degrees at 250 ft', () => {
    expect(altAngles(250).hundreds / DEG).toBeCloseTo(90, 6);
  });

  it('moves the ten-thousands pointer 36 degrees per 10,000 ft', () => {
    expect(altAngles(10000).tenThousands / DEG).toBeCloseTo(36, 6);
  });

  it('wraps negative altitudes into 0..2pi', () => {
    const a = altAngles(-250);
    expect(a.hundreds / DEG).toBeCloseTo(270, 6);
  });
});

describe('vsiAngle', () => {
  it('puts zero at 9 o\'clock', () => {
    expect(vsiAngle(0)).toBeCloseTo(-Math.PI / 2, 10);
  });

  it('increases with climb rate', () => {
    expect(vsiAngle(1000)).toBeLessThan(vsiAngle(2000));
    expect(vsiAngle(1000)).toBeGreaterThan(vsiAngle(0));
  });

  it('is symmetric about the zero mark', () => {
    for (const fpm of [100, 500, 1000, 1500, 2000]) {
      expect(vsiAngle(-fpm) + Math.PI / 2).toBeCloseTo(-(vsiAngle(fpm) + Math.PI / 2), 10);
    }
  });
});

describe('tachAngle', () => {
  it('increases with rpm', () => {
    expect(tachAngle(2700)).toBeGreaterThan(tachAngle(2100));
    expect(tachAngle(2100)).toBeGreaterThan(tachAngle(0));
  });
});

describe('vorRadialAndDeviation', () => {
  it('reads 103 magnetic due east of the LGA VOR (090 true + 13 W)', () => {
    const r = vorRadialAndDeviation(VOR.x + 10000, VOR.z, 103);
    expect(r.radialMagDeg).toBeCloseTo(103, 3);
    expect(r.toFrom).toBe('FROM');
    expect(r.deviationDeg).toBeCloseTo(0, 3);
  });

  it('reads 013 magnetic due north of the VOR', () => {
    const r = vorRadialAndDeviation(VOR.x, VOR.z - 10000, 13);
    expect(r.radialMagDeg).toBeCloseTo(13, 3);
    expect(r.toFrom).toBe('FROM');
  });

  it('flips to TO when the OBS course is the reciprocal', () => {
    const r = vorRadialAndDeviation(VOR.x + 10000, VOR.z, 283);
    expect(r.toFrom).toBe('TO');
    expect(r.deviationDeg).toBeCloseTo(0, 3);
  });

  it('flips to TO for a point west of the station on an eastbound course', () => {
    const r = vorRadialAndDeviation(VOR.x - 10000, VOR.z, 103);
    expect(r.radialMagDeg).toBeCloseTo(283, 3);
    expect(r.toFrom).toBe('TO');
    expect(r.deviationDeg).toBeCloseTo(0, 3);
  });

  it('deflects the needle toward the course line', () => {
    // 5 degrees south of the 103 radial while outbound: the course is to the left.
    const south = vorRadialAndDeviation(VOR.x + 10000 * Math.cos(5 * DEG), VOR.z + 10000 * Math.sin(5 * DEG), 103);
    expect(south.toFrom).toBe('FROM');
    expect(south.deviationDeg).toBeCloseTo(-5, 0);
    // Same point flying the reciprocal course TO the station: the course is to the right.
    const to = vorRadialAndDeviation(VOR.x + 10000 * Math.cos(5 * DEG), VOR.z + 10000 * Math.sin(5 * DEG), 283);
    expect(to.toFrom).toBe('TO');
    expect(to.deviationDeg).toBeCloseTo(5, 0);
  });
});
