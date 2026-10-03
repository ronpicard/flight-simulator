import { describe, expect, it } from 'vitest';
import {
  C172,
  createAircraftState,
  requestEngineStart,
  requestEngineStop,
  stepAircraft,
} from '../src/sim/flightModel.js';

const DT = 1 / 120;
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

// Advance `seconds` of simulated time. `controls` is an object or a function (state, t) -> object.
function run(state, controls, seconds, { env, onStep } = {}) {
  const steps = Math.round(seconds / DT);
  for (let i = 0; i < steps; i++) {
    const t = i * DT;
    const c = typeof controls === 'function' ? controls(state, t) : controls;
    stepAircraft(state, c, DT, env);
    if (onStep && onStep(state, t) === false) break;
    if (state.crashed) break;
  }
  return state;
}

const wingsLevel = (s) => clamp(-0.05 * s.out.rollDeg, -1, 1);

// Airspeed hold: outer IAS loop commands pitch, inner loop drives the elevator.
function speedHold(targetKias, { pitch0 = 8, throttle = 1, flaps = 0 } = {}) {
  let integral = 0;
  const c = { throttle, mixture: 1, flaps, elevator: 0.15, aileron: 0, rudder: 0 };
  return (s) => {
    const err = s.out.iasKt - targetKias;
    integral = clamp(integral + err * DT, -20, 20);
    const pitchCmd = clamp(pitch0 + 0.3 * err + 0.03 * integral, -5, 20);
    c.elevator = clamp(0.15 + 0.04 * (pitchCmd - s.out.pitchDeg) - 0.5 * s.angularVelocity.x, -1, 1);
    c.aileron = wingsLevel(s);
    return c;
  };
}

// Altitude hold (PI on altitude with vertical-speed damping) at a fixed throttle.
function altitudeHold(targetFt, throttle) {
  let integral = 0;
  const c = { throttle, mixture: 1, elevator: 0.12, aileron: 0, rudder: 0 };
  return (s) => {
    const err = targetFt - s.out.altitudeFt;
    integral = clamp(integral + err * DT, -400, 400);
    c.elevator = clamp(
      0.12 + 0.003 * err + 0.0004 * integral - 0.0003 * s.out.verticalSpeedFpm,
      -1,
      1,
    );
    c.aileron = wingsLevel(s);
    return c;
  };
}

describe('constants', () => {
  it('exports the V-speeds and gear points the cockpit relies on', () => {
    expect(C172.vSpeeds).toMatchObject({ vso: 40, vs1: 48, vr: 55, vx: 62, vy: 74, vne: 163 });
    expect(C172.gear.mainRight).toEqual([1.2, -1.3, 0.35]);
    expect(C172.gear.mainLeft).toEqual([-1.2, -1.3, 0.35]);
    expect(C172.gear.nose).toEqual([0, -1.3, -1.55]);
  });
});

describe('on the ground', () => {
  it('holds still at idle with the parking brake set', () => {
    const s = createAircraftState({ x: 100, z: -200, headingTrueDeg: 40 });
    const x0 = s.position.x;
    const z0 = s.position.z;
    run(s, { throttle: 0, mixture: 1, parkingBrake: true }, 10);
    expect(Math.hypot(s.position.x - x0, s.position.z - z0)).toBeLessThan(0.05);
    expect(s.out.pitchDeg).toBeGreaterThanOrEqual(0);
    expect(s.out.pitchDeg).toBeLessThanOrEqual(2.5);
    expect(s.engine.rpm).toBeGreaterThan(600);
    expect(s.engine.rpm).toBeLessThan(750);
    expect(Math.abs(s.out.altitudeFt - 21)).toBeLessThan(6);
    expect(s.crashed).toBe(false);
    expect(s.onGround).toBe(true);
  });

  it('reaches full-throttle static rpm and thrust targets', () => {
    const s = createAircraftState({});
    run(s, { throttle: 1, mixture: 1, parkingBrake: true }, 8);
    expect(s.engine.rpm).toBeGreaterThan(2300);
    expect(s.engine.rpm).toBeLessThan(2450);
    expect(s._sim.engOut.thrust).toBeGreaterThan(2500);
    expect(s._sim.engOut.thrust).toBeLessThan(3000);
  });

  it('accelerates straight down the runway and lifts off before 70 KIAS', () => {
    const heading = 40;
    const s = createAircraftState({ x: 0, z: 0, headingTrueDeg: heading });
    const rad = (heading * Math.PI) / 180;
    const lateral = () => s.position.x * Math.cos(rad) + s.position.z * Math.sin(rad);
    let maxLateral = 0;
    let rotating = false;
    let liftoffIas = null;
    let tReach55 = null;
    const c = { throttle: 1, mixture: 1, elevator: 0, rudder: 0, brakes: 0 };
    run(
      s,
      (st) => {
        let err = st.out.headingTrueDeg - heading;
        if (err > 180) err -= 360;
        if (err < -180) err += 360;
        c.rudder = clamp(-0.15 * err, -1, 1);
        c.elevator = rotating ? 0.35 : 0;
        return c;
      },
      45,
      {
        onStep: (st, t) => {
          maxLateral = Math.max(maxLateral, Math.abs(lateral()));
          if (st.out.iasKt >= 55 && tReach55 === null) {
            tReach55 = t;
            rotating = true;
          }
          if (!st.onGround && liftoffIas === null) {
            liftoffIas = st.out.iasKt;
            return false;
          }
          return true;
        },
      },
    );
    expect(tReach55).not.toBeNull();
    expect(tReach55).toBeLessThan(35);
    expect(maxLateral).toBeLessThan(5);
    expect(s.crashed).toBe(false);
    expect(liftoffIas).not.toBeNull();
    expect(liftoffIas).toBeLessThan(70);
  });

  it('stops the engine with mixture cut-off and restarts it with the starter', () => {
    const s = createAircraftState({});
    run(s, { throttle: 0, mixture: 0, parkingBrake: true }, 8);
    expect(s.engine.rpm).toBeLessThan(50);
    expect(s.engine.running).toBe(false);
    expect(s.engine.oilPressPsi).toBeLessThan(1);

    requestEngineStart(s);
    expect(s.engine.starting).toBe(true);
    const c = { throttle: 0, mixture: 1, parkingBrake: true };
    run(s, c, 3);
    expect(s.engine.running).toBe(true);
    run(s, c, 3);
    expect(s.engine.rpm).toBeGreaterThan(600);
    expect(s.engine.rpm).toBeLessThan(800);
  });

  it('requestEngineStop shuts the engine down', () => {
    const s = createAircraftState({});
    requestEngineStop(s);
    run(s, { throttle: 0, mixture: 1, parkingBrake: true }, 6);
    expect(s.engine.running).toBe(false);
    expect(s.engine.rpm).toBeLessThan(50);
  });

  it('stops combusting when the tanks are empty', () => {
    const s = createAircraftState({});
    s.fuel.leftGal = 0.0005;
    s.fuel.rightGal = 0.0005;
    run(s, { throttle: 1, mixture: 1, parkingBrake: true }, 4);
    expect(s.engine.running).toBe(false);
    expect(s.fuel.leftGal).toBeGreaterThanOrEqual(0);
  });
});

describe('in the air', () => {
  it('climbs at Vy with full throttle', () => {
    const s = createAircraftState({ headingTrueDeg: 90, onGround: false });
    run(s, speedHold(74, { pitch0: 8 }), 40);
    expect(s.crashed).toBe(false);
    expect(s.out.iasKt).toBeGreaterThan(70);
    expect(s.out.iasKt).toBeLessThan(80);
    expect(s.out.verticalSpeedFpm).toBeGreaterThan(600);
    expect(s.out.verticalSpeedFpm).toBeLessThan(900);
    expect(s.engine.rpm).toBeGreaterThan(2350);
    expect(s.engine.rpm).toBeLessThan(2600);
  });

  it('holds level flight near 110 KTAS with a mid throttle setting', () => {
    const tasAt = (throttle) => {
      const s = createAircraftState({ headingTrueDeg: 90, onGround: false });
      run(s, altitudeHold(s.out.altitudeFt, throttle), 90);
      return s;
    };
    let lo = 0.3;
    let hi = 1;
    for (let i = 0; i < 9; i++) {
      const mid = (lo + hi) / 2;
      if (tasAt(mid).out.tasKt < 110) lo = mid;
      else hi = mid;
    }
    const throttle = (lo + hi) / 2;
    const s = tasAt(throttle);
    expect(s.crashed).toBe(false);
    expect(Math.abs(s.out.tasKt - 110)).toBeLessThan(2);
    expect(Math.abs(s.out.altitudeFt - 1000)).toBeLessThan(30);
    expect(throttle).toBeGreaterThan(0.5);
    expect(throttle).toBeLessThan(0.85);
    expect(s.engine.rpm).toBeGreaterThan(2300);
    expect(s.engine.rpm).toBeLessThan(2550);
  });

  it('reaches about 120 KTAS and 2700 rpm at full throttle in level flight', () => {
    const s = createAircraftState({ headingTrueDeg: 90, onGround: false });
    run(s, altitudeHold(s.out.altitudeFt, 1), 90);
    expect(s.out.tasKt).toBeGreaterThan(115);
    expect(s.out.tasKt).toBeLessThan(125);
    expect(s.engine.rpm).toBeGreaterThan(2650);
    expect(s.engine.rpm).toBeLessThan(2750);
  });

  // Stall at idle: stabilise in a glide, then raise the elevator slowly.
  function stallRun(flaps) {
    const s = createAircraftState({ headingTrueDeg: 90, onGround: false });
    s.position.y = 1500;
    const alphaStall = flaps === 3 ? C172.stallAlphaDeg.flaps30 : C172.stallAlphaDeg.clean;
    const hold = speedHold(80, { pitch0: 0, throttle: 0, flaps });
    run(s, hold, 20);
    const base = hold(s).elevator;
    const c = { throttle: 0, mixture: 1, flaps, elevator: base, aileron: 0, rudder: 0 };
    let warnAt = null;
    let breakAt = null;
    let minIasBeforeBreak = Infinity;
    let peakRoll = 0;
    run(
      s,
      (st, t) => {
        c.elevator = clamp(base + 0.01 * t, -1, 1);
        c.aileron = breakAt === null ? wingsLevel(st) : 0;
        return c;
      },
      150,
      {
        onStep: (st, t) => {
          if (warnAt === null && st.out.stallWarning) warnAt = t;
          if (breakAt === null) {
            minIasBeforeBreak = Math.min(minIasBeforeBreak, st.out.iasKt);
            if (st.out.aoaDeg >= alphaStall) breakAt = t;
          } else {
            peakRoll = Math.max(peakRoll, Math.abs(st.out.rollDeg));
            if (t > breakAt + 4) return false;
          }
          return true;
        },
      },
    );
    return { s, warnAt, breakAt, minIasBeforeBreak, peakRoll };
  }

  it('warns before the clean stall, which breaks at 42-52 KIAS', () => {
    const r = stallRun(0);
    expect(r.breakAt).not.toBeNull();
    expect(r.warnAt).not.toBeNull();
    expect(r.warnAt).toBeLessThan(r.breakAt);
    expect(r.minIasBeforeBreak).toBeGreaterThan(42);
    expect(r.minIasBeforeBreak).toBeLessThan(52);
    expect(r.s.crashed).toBe(false);
  });

  it('stalls at 36-46 KIAS with full flaps', () => {
    const r = stallRun(3);
    expect(r.breakAt).not.toBeNull();
    expect(r.warnAt).toBeLessThan(r.breakAt);
    expect(r.minIasBeforeBreak).toBeGreaterThan(36);
    expect(r.minIasBeforeBreak).toBeLessThan(46);
    expect(r.s.crashed).toBe(false);
  });

  it('recovers from a stall when the elevator is released and power is added', () => {
    const r = stallRun(0);
    const s = r.s;
    run(s, { throttle: 1, mixture: 1, elevator: 0, aileron: 0, rudder: 0 }, 15);
    expect(s.crashed).toBe(false);
    expect(s.out.aoaDeg).toBeLessThan(12);
    expect(s.out.iasKt).toBeGreaterThan(60);
  });

  it('responds to the controls with the pilot sign conventions', () => {
    const base = createAircraftState({ headingTrueDeg: 90, onGround: false });
    const neutral = { throttle: 0.65, mixture: 1, elevator: 0.12, aileron: 0, rudder: 0 };
    run(base, neutral, 1);

    const aileron = createAircraftState({ headingTrueDeg: 90, onGround: false });
    run(aileron, { ...neutral, aileron: 0.5 }, 1);
    expect(aileron.out.rollDeg).toBeGreaterThan(base.out.rollDeg + 1);
    expect(aileron.out.rollDeg).toBeGreaterThan(0);

    const left = createAircraftState({ headingTrueDeg: 90, onGround: false });
    run(left, { ...neutral, aileron: -0.5 }, 1);
    expect(left.out.rollDeg).toBeLessThan(-1);

    const elevator = createAircraftState({ headingTrueDeg: 90, onGround: false });
    run(elevator, { ...neutral, elevator: 0.5 }, 1);
    expect(elevator.out.pitchDeg).toBeGreaterThan(base.out.pitchDeg + 1);

    const rudder = createAircraftState({ headingTrueDeg: 90, onGround: false });
    run(rudder, { ...neutral, rudder: 0.5 }, 1);
    expect(rudder.out.headingTrueDeg).toBeGreaterThan(base.out.headingTrueDeg + 0.2);
  });

  it('yaws gently with half rudder and rolls briskly with full aileron', () => {
    const neutral = { throttle: 0.65, mixture: 1, elevator: 0.12, aileron: 0, rudder: 0 };
    const rates = (controls) => {
      const s = createAircraftState({ headingTrueDeg: 90, onGround: false });
      run(s, neutral, 1);
      const max = { roll: 0, yaw: 0 };
      run(s, { ...neutral, ...controls }, 2, {
        onStep: (st) => {
          max.roll = Math.max(max.roll, Math.abs(st.angularVelocity.z) * (180 / Math.PI));
          max.yaw = Math.max(max.yaw, Math.abs(st.angularVelocity.y) * (180 / Math.PI));
        },
      });
      return { ...max, bank: Math.abs(s.out.rollDeg) };
    };
    const rudder = rates({ rudder: 0.5 });
    expect(rudder.yaw).toBeLessThan(12);
    expect(rudder.bank).toBeLessThan(15);
    expect(rates({ aileron: 1 }).roll).toBeGreaterThan(50);
  });

  it('burns fuel equally from both tanks', () => {
    const s = createAircraftState({ headingTrueDeg: 90, onGround: false });
    run(s, altitudeHold(s.out.altitudeFt, 0.65), 60);
    const burnedL = 24 - s.fuel.leftGal;
    const burnedR = 24 - s.fuel.rightGal;
    expect(burnedL).toBeGreaterThan(0);
    expect(burnedL).toBeCloseTo(burnedR, 6);
    expect(s.engine.fuelFlowGph).toBeGreaterThan(8);
    expect(s.engine.fuelFlowGph).toBeLessThan(12);
  });

  it('windmills with the engine stopped', () => {
    const s = createAircraftState({ headingTrueDeg: 90, onGround: false });
    requestEngineStop(s);
    run(s, speedHold(90, { pitch0: 0, throttle: 0 }), 20);
    expect(s.engine.running).toBe(false);
    expect(s.engine.rpm).toBeGreaterThan(300);
    expect(s.engine.oilPressPsi).toBeGreaterThan(0);
  });
});

describe('touchdown and crashes', () => {
  const idle = { throttle: 0, mixture: 1, elevator: 0, aileron: 0, rudder: 0 };

  function descend(sinkMps, height = 3) {
    const s = createAircraftState({ x: 0, z: 0, headingTrueDeg: 0, onGround: false });
    s.position.y = height;
    s.velocity.set(0, -sinkMps, 0);
    return s;
  }

  it('crashes with a hard landing at -6 m/s', () => {
    const s = descend(6);
    run(s, idle, 4);
    expect(s.crashed).toBe(true);
    expect(s.crashReason).toBe('Hard landing');
  });

  describe('buildings', () => {
    const cruise = { throttle: 0.65, mixture: 1, elevator: 0.12, aileron: 0, rudder: 0 };

    function flyEast(zOffset) {
      const s = createAircraftState({ headingTrueDeg: 90, onGround: false });
      const x0 = s.position.x;
      const z0 = s.position.z;
      const env = {
        obstacleAt: (x, y, z) =>
          x > x0 + 150 && x < x0 + 200 && Math.abs(z - (z0 + zOffset)) < 100 && y < 2000,
      };
      run(s, cruise, 10, { env });
      return s;
    }

    it('crashes into a building in its path', () => {
      const s = flyEast(0);
      expect(s.crashed).toBe(true);
      expect(s.crashReason).toBe('Hit a building');
    });

    it('ignores buildings it does not touch', () => {
      const s = flyEast(500);
      expect(s.crashed).toBe(false);
    });
  });

  it('survives a gentle -1 m/s touchdown', () => {
    const s = descend(1, 1.5);
    run(s, { ...idle, parkingBrake: true }, 5);
    expect(s.crashed).toBe(false);
    expect(s.onGround).toBe(true);
    expect(s.out.aglFt).toBeLessThan(1);
  });

  it('freezes the state once crashed', () => {
    const s = descend(6);
    run(s, idle, 4);
    const pos = s.position.clone();
    const reason = s.crashReason;
    run(s, { ...idle, throttle: 1 }, 2);
    expect(s.position.distanceTo(pos)).toBe(0);
    expect(s.crashReason).toBe(reason);
  });

  it('ditches when the surface below is water', () => {
    const s = descend(1, 1.5);
    run(s, idle, 3, { env: { surfaceAt: () => 'water' } });
    expect(s.crashed).toBe(true);
    expect(s.crashReason).toBe('Ditched in the water');
  });

  it('strikes a wing when touching down with a large bank', () => {
    const s = descend(1, 1.8);
    s.quaternion.setFromAxisAngle({ x: 0, y: 0, z: 1 }, 0.5); // about 29 deg, left wing down
    run(s, idle, 3);
    expect(s.crashed).toBe(true);
    expect(s.crashReason).toBe('Wing strike');
  });

  it('rolls slower and straighter on grass than a braked roll on pavement', () => {
    const coast = (surface, brakes) => {
      const s = createAircraftState({ headingTrueDeg: 0 });
      s.velocity.set(0, 0, -20);
      run(s, { throttle: 0, mixture: 1, brakes }, 6, { env: { surfaceAt: () => surface } });
      return -s.position.z;
    };
    const paved = coast('paved', 0);
    const grass = coast('grass', 0);
    const braked = coast('paved', 1);
    expect(paved).toBeGreaterThan(grass);
    expect(grass).toBeGreaterThan(braked);
  });

  // Regression: full rudder reversals during a fast taxi used to roll the aircraft 20° on its gear and
  // report a wing strike.
  it('steers tightly at taxi speed and gently on the takeoff roll', () => {
    const yawRateAt = (kt) => {
      const s = createAircraftState({ headingTrueDeg: 90 });
      run(s, { throttle: 1, mixture: 1 }, 60, { onStep: (st) => st.out.groundSpeedKt < kt });
      let max = 0;
      run(s, { throttle: 0.3, mixture: 1, rudder: 0.5 }, 1, {
        onStep: (st) => {
          max = Math.max(max, Math.abs(st.angularVelocity.y) * (180 / Math.PI));
        },
      });
      return max;
    };
    const taxi = yawRateAt(5);
    const roll = yawRateAt(30);
    expect(taxi).toBeGreaterThan(6);
    expect(roll).toBeLessThan(9);
  });

  it('turns gently and steadily on small rudder during a fast ground roll', () => {
    const rollAt = (kt) => {
      const s = createAircraftState({ headingTrueDeg: 90 });
      run(s, { throttle: 1, mixture: 1 }, 60, { onStep: (st) => st.out.groundSpeedKt < kt });
      return s;
    };
    const yawDeg = (s) => s.angularVelocity.y * (180 / Math.PI);
    // A third of right rudder held for three seconds: a steady turn, not one that keeps building.
    const held = rollAt(45);
    let early = 0;
    let late = 0;
    run(held, { throttle: 1, mixture: 1, rudder: 0.3 }, 3, {
      onStep: (st, t) => {
        if (t < 1) early = Math.max(early, Math.abs(yawDeg(st)));
        else late = Math.max(late, Math.abs(yawDeg(st)));
      },
    });
    expect(early).toBeLessThan(3.5);
    expect(late).toBeLessThan(1.5 * early);
    // A short tap: the yaw settles instead of swinging the other way.
    const tapped = rollAt(45);
    run(tapped, (st, t) => ({ throttle: 1, mixture: 1, rudder: t < 0.5 ? 0.3 : 0 }), 2.5);
    expect(Math.abs(yawDeg(tapped))).toBeLessThan(1.5);
  });

  it('survives full rudder reversals during a fast ground roll', () => {
    const s = createAircraftState({ headingTrueDeg: 302 });
    run(s, (st, t) => {
      const fast = st.out.groundSpeedKt > 25;
      return {
        throttle: st.out.groundSpeedKt > 40 ? 0.4 : 1,
        mixture: 1,
        rudder: fast ? Math.sign(Math.sin(Math.PI * t)) : 0,
      };
    }, 20);
    expect(s.crashed).toBe(false);
    expect(Math.abs(s.out.rollDeg)).toBeLessThan(10);
  });
});
