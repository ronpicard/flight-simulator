import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyExpo, createControls, viewFov } from '../src/input/controls.js';

describe('applyExpo', () => {
  it('maps 0 to 0 and +-1 to +-1', () => {
    for (const k of [0, 0.3, 0.5, 1]) {
      expect(applyExpo(0, k)).toBe(0);
      expect(applyExpo(1, k)).toBeCloseTo(1);
      expect(applyExpo(-1, k)).toBeCloseTo(-1);
    }
  });

  it('is odd-symmetric', () => {
    for (const x of [0.1, 0.35, 0.7, 0.95]) {
      expect(applyExpo(-x, 0.4)).toBeCloseTo(-applyExpo(x, 0.4));
    }
  });

  it('softens small deflections when k > 0 and is linear at k = 0', () => {
    expect(applyExpo(0.5, 0)).toBeCloseTo(0.5);
    expect(applyExpo(0.5, 0.5)).toBeLessThan(0.5);
  });
});

describe('keyboard yoke and rudder', () => {
  // Minimal DOM stand-ins so createControls attaches its key listeners in Node.
  beforeEach(() => {
    globalThis.window = new EventTarget();
    globalThis.document = new EventTarget();
  });
  afterEach(() => {
    delete globalThis.window;
    delete globalThis.document;
  });
  const key = (type, code) => globalThis.window.dispatchEvent(Object.assign(new Event(type), { code }));
  const run = (api, seconds) => {
    for (let t = 0; t < seconds; t += 1 / 60) api.update(1 / 60);
  };
  const hold = (api, code, seconds) => {
    key('keydown', code);
    run(api, seconds);
    key('keyup', code);
  };

  it('deflects further the longer a key is held, and stays there on release', () => {
    const api = createControls(null, null);
    hold(api, 'KeyS', 0.2);
    const short = api.controls.elevator;
    expect(short).toBeGreaterThan(0.05);
    run(api, 2);
    expect(api.controls.elevator).toBeCloseTo(short, 6);
    hold(api, 'KeyS', 0.3);
    expect(api.controls.elevator).toBeGreaterThan(short);
    expect(api.controls.elevator).toBeLessThan(1);
  });

  it('moves the yoke back with the opposite key and centres it with X', () => {
    const api = createControls(null, null);
    hold(api, 'KeyD', 1);
    const right = api.controls.aileron;
    expect(right).toBeGreaterThan(0.1);
    hold(api, 'KeyA', 0.3);
    expect(api.controls.aileron).toBeLessThan(right);
    expect(api.controls.aileron).toBeGreaterThan(0);
    hold(api, 'KeyW', 0.5);
    key('keydown', 'KeyX');
    key('keyup', 'KeyX');
    run(api, 0.1);
    expect(api.controls.aileron).toBe(0);
    expect(api.controls.elevator).toBe(0);
  });

  it('holds the rudder where it is left, and X centres it', () => {
    const api = createControls(null, null);
    hold(api, 'KeyE', 0.5);
    const right = api.controls.rudder;
    expect(right).toBeGreaterThan(0.05);
    run(api, 1);
    expect(api.controls.rudder).toBeCloseTo(right, 6);
    hold(api, 'KeyQ', 1.5);
    expect(api.controls.rudder).toBeLessThan(0);
    key('keydown', 'KeyX');
    key('keyup', 'KeyX');
    run(api, 0.1);
    expect(api.controls.rudder).toBe(0);
  });

  it('nudges roll and rudder a little on a tap, for fine corrections', () => {
    const api = createControls(null, null);
    hold(api, 'KeyD', 1 / 60);
    expect(api.controls.aileron).toBeGreaterThan(0);
    expect(api.controls.aileron).toBeLessThan(0.05);
    hold(api, 'KeyA', 1 / 60);
    expect(Math.abs(api.controls.aileron)).toBeLessThan(0.005); // the opposite tap undoes it
    hold(api, 'KeyE', 0.1);
    expect(api.controls.rudder).toBeGreaterThan(0);
    expect(api.controls.rudder).toBeLessThan(0.05);
  });

  it('nudges pitch a little on a tap, for fine corrections', () => {
    const api = createControls(null, null);
    hold(api, 'KeyS', 0.1);
    expect(api.controls.elevator).toBeGreaterThan(0);
    expect(api.controls.elevator).toBeLessThan(0.06);
    hold(api, 'KeyW', 0.1);
    expect(Math.abs(api.controls.elevator)).toBeLessThan(0.01); // the opposite tap undoes it
    const api2 = createControls(null, null);
    hold(api2, 'KeyS', 1.5);
    expect(api2.controls.elevator).toBe(1); // a long hold still reaches full back
  });

  it('speeds up the longer a roll key is held, reaching full roll in just over a second', () => {
    const api = createControls(null, null);
    hold(api, 'KeyD', 0.25);
    const quarter = api.controls.aileron;
    expect(quarter).toBeLessThan(0.15);
    const api2 = createControls(null, null);
    hold(api2, 'KeyD', 0.5);
    expect(api2.controls.aileron).toBeGreaterThan(2 * quarter);
    const api3 = createControls(null, null);
    hold(api3, 'KeyD', 0.8);
    expect(api3.controls.aileron).toBeLessThan(1); // not too aggressive
    hold(api3, 'KeyD', 0.6);
    expect(api3.controls.aileron).toBe(1);
  });

  it('K toggles the controls legend', () => {
    let toggles = 0;
    createControls(null, { toggleLegend: () => toggles++ });
    key('keydown', 'KeyK');
    key('keyup', 'KeyK');
    expect(toggles).toBe(1);
  });

  it('starts full rich; holding , leans and . enriches, and it stays where it is left', () => {
    const api = createControls(null, null);
    expect(api.controls.mixture).toBe(1);
    hold(api, 'Comma', 1.5);
    const leaned = api.controls.mixture;
    expect(leaned).toBeGreaterThan(0.6);
    expect(leaned).toBeLessThan(0.8);
    run(api, 2);
    expect(api.controls.mixture).toBeCloseTo(leaned, 6);
    hold(api, 'Period', 5);
    expect(api.controls.mixture).toBe(1);
    hold(api, 'Comma', 10);
    expect(api.controls.mixture).toBe(0);
  });

  it('steps the mixture with the touch Lean and Rich buttons', () => {
    const handlers = new Map();
    const hud = { on: (action, cb) => handlers.set(action, cb) };
    const api = createControls(null, hud);
    handlers.get('mixture-lean')();
    handlers.get('mixture-lean')();
    expect(api.controls.mixture).toBeCloseTo(0.8);
    handlers.get('mixture-rich')();
    expect(api.controls.mixture).toBeCloseTo(0.9);
  });
});

describe('look around', () => {
  beforeEach(() => {
    globalThis.window = new EventTarget();
    globalThis.document = new EventTarget();
  });
  afterEach(() => {
    delete globalThis.window;
    delete globalThis.document;
  });
  const key = (type, code) => globalThis.window.dispatchEvent(Object.assign(new Event(type), { code }));
  const hold = (api, code, seconds) => {
    key('keydown', code);
    for (let t = 0; t < seconds; t += 1 / 60) api.update(1 / 60);
    key('keyup', code);
  };

  it('arrow keys turn the view and leave the yoke alone; the view stays until C resets it', () => {
    const api = createControls(null, null);
    const start = { ...api.look };
    hold(api, 'ArrowLeft', 0.5);
    expect(api.look.yaw).toBeGreaterThan(start.yaw + 20); // positive yaw looks left
    hold(api, 'ArrowUp', 0.5);
    expect(api.look.pitch).toBeGreaterThan(start.pitch + 10);
    const turned = { ...api.look };
    api.update(1);
    expect(api.look).toEqual(turned);
    expect(api.controls.aileron).toBe(0);
    expect(api.controls.elevator).toBe(0);
    hold(api, 'ArrowRight', 5);
    expect(api.look.yaw).toBeLessThan(-90);
    key('keydown', 'KeyC');
    key('keyup', 'KeyC');
    expect(api.look).toEqual(start);
  });

  it('a double tap on the canvas resets the view', () => {
    const canvas = Object.assign(new EventTarget(), {
      style: {},
      setPointerCapture() {},
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 300 }),
    });
    const api = createControls(canvas, null);
    const start = { ...api.look };
    const pointer = (type, x, y, time) => {
      const e = Object.assign(new Event(type), { pointerId: 1, pointerType: 'touch', clientX: x, clientY: y });
      Object.defineProperty(e, 'timeStamp', { value: time });
      canvas.dispatchEvent(e);
    };
    pointer('pointerdown', 100, 100, 0);
    pointer('pointermove', 200, 160, 50);
    pointer('pointerup', 200, 160, 100);
    expect(api.look.yaw).not.toBe(start.yaw);
    pointer('pointerdown', 150, 150, 1000);
    pointer('pointerup', 150, 150, 1050);
    expect(api.look.yaw).not.toBe(start.yaw); // a single tap does not reset
    pointer('pointerdown', 152, 150, 1250);
    pointer('pointerup', 152, 150, 1300);
    expect(api.look).toEqual(start);
  });
});

describe('default view', () => {
  it('looks nearly level, like sitting in the seat, and reaches down to the rudder pedals', () => {
    const { look } = createControls(null, null);
    const top = -look.pitch - look.fov / 2; // degrees above eye level at the top edge (negative = above)
    const bottom = -look.pitch + look.fov / 2; // degrees below eye level at the bottom edge
    expect(top).toBeLessThan(-10);
    expect(bottom).toBeGreaterThanOrEqual(50); // the pedal faces sit about 42-48 degrees below eye level
    expect(look.pitch).toBeGreaterThanOrEqual(-12); // nearly level, not looking down at the panel
    expect(-look.pitch / look.fov).toBeGreaterThan(0.1); // horizon just above the middle of the screen
  });
});

describe('viewFov', () => {
  const hfov = (v, aspect) => (Math.atan(Math.tan((v * Math.PI) / 360) * aspect) * 360) / Math.PI;

  it('returns the field of view unchanged on 16:9 and wider screens', () => {
    expect(viewFov(56, 16 / 9)).toBeCloseTo(56, 9);
    expect(viewFov(56, 21 / 9)).toBe(56);
  });

  it('keeps the 16:9 horizontal extent on narrower screens', () => {
    for (const aspect of [4 / 3, 1, 9 / 19.5]) {
      expect(hfov(viewFov(56, aspect), aspect)).toBeCloseTo(hfov(56, 16 / 9), 6);
      expect(viewFov(56, aspect)).toBeGreaterThan(56);
    }
  });

  it('ignores a missing aspect', () => {
    expect(viewFov(56, 0)).toBe(56);
    expect(viewFov(56, NaN)).toBe(56);
  });
});
