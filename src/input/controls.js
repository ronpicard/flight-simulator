// Input merging: keyboard, gamepad, touch (via the HUD) and mouse/touch look.
// Writes the shared `controls` object that the flight model and cockpit read.

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// Keyboard yoke and rudder: axis units per second while a key is held; they stay on release.
// The keys favour fine corrections: a tap nudges the control a little, and a hold starts slowly
// and speeds up to `rate[1]` after `rampS` seconds, so short presses do not overshoot.
const KB_FINE = {
  elevator: { nudge: 0.04, rate: [0.3, 1.25], rampS: 1 },
  aileron: { nudge: 0.04, rate: [0.25, 1.6], rampS: 1 },
  rudder: { nudge: 0.04, rate: [0.25, 1], rampS: 1 },
};
const KB_NUDGE = {
  KeyW: ['elevator', -1],
  KeyS: ['elevator', 1],
  KeyA: ['aileron', -1],
  KeyD: ['aileron', 1],
  KeyQ: ['rudder', -1],
  KeyE: ['rudder', 1],
  Numpad0: ['rudder', 1],
  NumpadEnter: ['rudder', 1],
};
const KB_EXPO = 0.3;
const PAD_DEADZONE = 0.08;
const PAD_EXPO = 0.5;
const TOUCH_EXPO = 0.4;
const THROTTLE_RATE = 0.5; // per second
const TRIM_RATE = 0.25; // per second
const TRIM_STEP = 0.05;
const MIXTURE_RATE = 0.2; // per second while , or . is held
const MIXTURE_STEP = 0.1; // per tap of the touch LEAN / RICH buttons
const FLAPS_MAX = 3;

const LOOK_YAW_MAX = 150;
const LOOK_PITCH_MIN = -60;
const LOOK_PITCH_MAX = 70;
// Default view: seated, looking nearly level over the glareshield, zoomed out just enough to show the
// tops of the rudder pedals. `fov` is the vertical field of view on a 16:9 screen (see viewFov).
const LOOK_DEFAULT = { yaw: 0, pitch: -12, fov: 76 };
const FOV_MIN = 30;
const FOV_MAX = 100;
const VIEW_REF_ASPECT = 16 / 9;
const LOOK_KEY_RATE = { yaw: 70, pitch: 45 }; // degrees per second while an arrow key is held
const DOUBLE_TAP_MS = 320;
const DOUBLE_TAP_PX = 30;
const CLICK_SLOP_PX = 6;
const LOOK_SENS = { mouse: 0.25, touch: 0.35, pen: 0.35 };

// Actions the HUD emits that this module handles and re-emits.
const HUD_FORWARDED = [
  'flaps-up',
  'flaps-down',
  'parking-brake',
  'engine-toggle',
  'trim-up',
  'trim-down',
  'mixture-lean',
  'mixture-rich',
  'view-reset',
];

/** Odd response curve: (1 - k) x + k x^3. k = 0 is linear; k = 1 is fully cubic. */
export function applyExpo(x, k) {
  return (1 - k) * x + k * x * x * x;
}

/**
 * Vertical field of view for the camera. `fovDeg` is the vertical FOV on a 16:9 screen; narrower
 * screens (portrait phones, 4:3) keep that horizontal extent instead of shrinking it, and wider
 * screens keep the vertical FOV and see more to the sides.
 */
export function viewFov(fovDeg, aspect) {
  if (!(aspect > 0) || aspect >= VIEW_REF_ASPECT) return fovDeg;
  const half = (fovDeg * Math.PI) / 360;
  return (Math.atan((Math.tan(half) * VIEW_REF_ASPECT) / aspect) * 360) / Math.PI;
}

function deadzone(x, dz) {
  const a = Math.abs(x);
  if (a <= dz) return 0;
  return Math.sign(x) * Math.min(1, (a - dz) / (1 - dz));
}

function isTypingTarget(t) {
  if (!t || !t.tagName) return false;
  const tag = t.tagName;
  return tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || t.isContentEditable === true;
}

export function createControls(canvasEl, hud) {
  const controls = {
    elevator: 0,
    aileron: 0,
    rudder: 0,
    throttle: 0,
    mixture: 1,
    flaps: 0,
    elevatorTrim: 0.15,
    brakes: 0,
    parkingBrake: true,
  };
  const look = { ...LOOK_DEFAULT };

  const listeners = new Map();
  function on(action, cb) {
    let set = listeners.get(action);
    if (!set) listeners.set(action, (set = new Set()));
    set.add(cb);
    return () => set.delete(cb);
  }
  function emit(action, payload) {
    const set = listeners.get(action);
    if (set) for (const cb of [...set]) cb(payload);
  }

  function resetView() {
    look.yaw = LOOK_DEFAULT.yaw;
    look.pitch = LOOK_DEFAULT.pitch;
    look.fov = LOOK_DEFAULT.fov;
  }

  // Run an action's internal effect (if any), then re-emit it so main.js can react.
  function trigger(action) {
    switch (action) {
      case 'flaps-up':
        controls.flaps = clamp(Math.round(controls.flaps) - 1, 0, FLAPS_MAX);
        break;
      case 'flaps-down':
        controls.flaps = clamp(Math.round(controls.flaps) + 1, 0, FLAPS_MAX);
        break;
      case 'parking-brake':
        controls.parkingBrake = !controls.parkingBrake;
        break;
      case 'trim-up':
        controls.elevatorTrim = clamp(controls.elevatorTrim + TRIM_STEP, -1, 1);
        break;
      case 'trim-down':
        controls.elevatorTrim = clamp(controls.elevatorTrim - TRIM_STEP, -1, 1);
        break;
      case 'mixture-lean':
        controls.mixture = clamp(controls.mixture - MIXTURE_STEP, 0, 1);
        break;
      case 'mixture-rich':
        controls.mixture = clamp(controls.mixture + MIXTURE_STEP, 0, 1);
        break;
      case 'centre-controls':
        kb.elevator = 0;
        kb.aileron = 0;
        kb.rudder = 0;
        break;
      case 'view-reset':
        resetView();
        break;
      case 'legend':
        hud?.toggleLegend?.();
        break;
      case 'toggle-data':
        hud?.toggleData?.();
        break;
      case 'atc':
        hud?.toggleAtc?.();
        break;
      case 'help':
        hud?.toggleHelp?.();
        break;
      default:
        break;
    }
    emit(action);
  }

  if (hud?.on) {
    for (const a of HUD_FORWARDED) hud.on(a, () => trigger(a));
  }

  // ---- Keyboard ------------------------------------------------------------
  const held = new Set();

  const EDGE_ACTIONS = {
    BracketRight: 'flaps-down',
    KeyG: 'flaps-down',
    BracketLeft: 'flaps-up',
    KeyT: 'flaps-up',
    KeyP: 'parking-brake',
    KeyI: 'engine-toggle',
    KeyM: 'mixture-toggle',
    KeyC: 'view-reset',
    KeyX: 'centre-controls',
    KeyK: 'legend',
    Numpad5: 'view-reset',
    Backquote: 'atc',
    KeyO: 'atc',
    KeyH: 'help',
    Escape: 'pause',
    Pause: 'pause',
    KeyV: 'toggle-data',
  };
  const HELD_CODES = new Set([
    'ArrowUp', 'KeyW', 'ArrowDown', 'KeyS', 'ArrowLeft', 'KeyA', 'ArrowRight', 'KeyD',
    'KeyQ', 'KeyE', 'Numpad0', 'NumpadEnter',
    'KeyR', 'PageUp', 'Equal', 'KeyF', 'PageDown', 'Minus',
    'Home', 'KeyU', 'End', 'KeyJ', 'Space', 'Comma', 'Period',
  ]);
  const digitThrottle = (code) => {
    const m = /^Digit(\d)$/.exec(code);
    if (!m) return null;
    const n = Number(m[1]);
    return n === 0 ? 1 : n / 10;
  };

  function onKeyDown(e) {
    if (isTypingTarget(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
    const code = e.code;
    if (code === 'KeyF' && e.shiftKey) {
      controls.throttle = 0;
      e.preventDefault();
      return;
    }
    const digit = digitThrottle(code);
    if (digit !== null) {
      controls.throttle = digit;
      e.preventDefault();
      return;
    }
    if (HELD_CODES.has(code)) {
      const nudge = KB_NUDGE[code];
      if (nudge && !e.repeat && !held.has(code)) {
        const [axis, dir] = nudge;
        kb[axis] = clamp(kb[axis] + dir * KB_FINE[axis].nudge, -1, 1);
      }
      held.add(code);
      e.preventDefault();
      return;
    }
    const action = EDGE_ACTIONS[code];
    if (action) {
      e.preventDefault();
      if (!e.repeat) trigger(action);
    }
  }
  function onKeyUp(e) {
    held.delete(e.code);
  }
  function releaseAll() {
    held.clear();
  }

  const anyHeld = (...codes) => codes.some((c) => held.has(c));

  const kb = { elevator: 0, aileron: 0, rudder: 0 };
  const kbHold = { elevator: 0, aileron: 0, rudder: 0 }; // seconds the current key on each axis has been held

  // ---- Gamepad ---------------------------------------------------------------
  let padPrev = [];
  function readPad() {
    const pads = typeof navigator !== 'undefined' && navigator.getGamepads ? navigator.getGamepads() : null;
    if (!pads) return null;
    for (const p of pads) if (p && p.connected) return p;
    return null;
  }
  const padButton = (p, i) => !!p.buttons[i]?.pressed;
  const padValue = (p, i) => p.buttons[i]?.value ?? (padButton(p, i) ? 1 : 0);

  // ---- Per-frame update ------------------------------------------------------
  let lastThrottleSynced = null;

  function fineRate(axis, dir, dt) {
    if (!dir) {
      kbHold[axis] = 0;
      return 0;
    }
    kbHold[axis] += dt;
    const { rate, rampS } = KB_FINE[axis];
    const t = Math.min(1, kbHold[axis] / rampS);
    return rate[0] + (rate[1] - rate[0]) * t * t * (3 - 2 * t);
  }

  function update(dt) {
    const touch = hud?.touch;

    // Keyboard yoke and rudder work like a trim wheel: holding a key moves the control at a
    // steady rate and it stays where it is left (X centres them).
    const tPitch = (held.has('KeyS') ? 1 : 0) - (held.has('KeyW') ? 1 : 0);
    const tRoll = (held.has('KeyD') ? 1 : 0) - (held.has('KeyA') ? 1 : 0);
    const tRud = (anyHeld('KeyE', 'Numpad0', 'NumpadEnter') ? 1 : 0) - (held.has('KeyQ') ? 1 : 0);
    kb.elevator = clamp(kb.elevator + tPitch * fineRate('elevator', tPitch, dt) * dt, -1, 1);
    kb.aileron = clamp(kb.aileron + tRoll * fineRate('aileron', tRoll, dt) * dt, -1, 1);
    kb.rudder = clamp(kb.rudder + tRud * fineRate('rudder', tRud, dt) * dt, -1, 1);

    // Arrow keys turn the head the same way: hold to look, the view stays (C resets it).
    const lookYaw = (held.has('ArrowLeft') ? 1 : 0) - (held.has('ArrowRight') ? 1 : 0);
    const lookPitch = (held.has('ArrowUp') ? 1 : 0) - (held.has('ArrowDown') ? 1 : 0);
    if (lookYaw) look.yaw = clamp(look.yaw + lookYaw * LOOK_KEY_RATE.yaw * dt, -LOOK_YAW_MAX, LOOK_YAW_MAX);
    if (lookPitch) look.pitch = clamp(look.pitch + lookPitch * LOOK_KEY_RATE.pitch * dt, LOOK_PITCH_MIN, LOOK_PITCH_MAX);

    let elevator = applyExpo(kb.elevator, KB_EXPO);
    let aileron = applyExpo(kb.aileron, KB_EXPO);
    let rudder = applyExpo(kb.rudder, KB_EXPO);
    let brakes = held.has('Space') ? 1 : 0;

    let throttleRate = (anyHeld('KeyR', 'PageUp', 'Equal') ? 1 : 0) - (anyHeld('KeyF', 'PageDown', 'Minus') ? 1 : 0);

    // Gamepad overrides an axis while it is outside the deadzone.
    const pad = readPad();
    if (pad) {
      const lx = deadzone(pad.axes[0] ?? 0, PAD_DEADZONE);
      const ly = deadzone(pad.axes[1] ?? 0, PAD_DEADZONE);
      const rx = deadzone(pad.axes[2] ?? 0, PAD_DEADZONE);
      if (lx !== 0) aileron = applyExpo(lx, PAD_EXPO);
      if (ly !== 0) elevator = applyExpo(ly, PAD_EXPO); // stick down = pull
      if (rx !== 0) rudder = applyExpo(rx, PAD_EXPO);
      const trig = padValue(pad, 7) - padValue(pad, 6);
      if (Math.abs(trig) > 0.05) throttleRate = trig;
      if (padButton(pad, 4) && padButton(pad, 5)) brakes = 1;
      const edge = (i) => padButton(pad, i) && !padPrev[i];
      if (edge(0)) trigger('flaps-down');
      if (edge(1)) trigger('flaps-up');
      if (edge(2)) trigger('parking-brake');
      padPrev = pad.buttons.map((b) => !!b?.pressed);
    } else {
      padPrev = [];
    }

    // Touch overrides when in use.
    if (touch) {
      const sx = touch.stick?.x ?? 0;
      const sy = touch.stick?.y ?? 0;
      if (touch.active || sx !== 0 || sy !== 0) {
        aileron = applyExpo(clamp(sx, -1, 1), TOUCH_EXPO);
        elevator = applyExpo(clamp(sy, -1, 1), TOUCH_EXPO);
      }
      if (touch.rudder) rudder = clamp(touch.rudder, -1, 1);
      if (touch.brakes) brakes = 1;
    }

    controls.elevator = clamp(elevator, -1, 1);
    controls.aileron = clamp(aileron, -1, 1);
    controls.rudder = clamp(rudder, -1, 1);
    controls.brakes = brakes;

    // Throttle: lever while dragging, otherwise rate input; keep the lever in sync.
    if (touch?.throttleDragging) {
      controls.throttle = clamp(touch.throttle, 0, 1);
    } else if (throttleRate !== 0) {
      controls.throttle = clamp(controls.throttle + throttleRate * THROTTLE_RATE * dt, 0, 1);
    }
    if (hud?.setThrottleDisplay && !touch?.throttleDragging && controls.throttle !== lastThrottleSynced) {
      hud.setThrottleDisplay(controls.throttle);
      lastThrottleSynced = controls.throttle;
    }

    // Trim.
    const trimDir = (anyHeld('Home', 'KeyU') ? 1 : 0) - (anyHeld('End', 'KeyJ') ? 1 : 0);
    if (trimDir !== 0) {
      controls.elevatorTrim = clamp(controls.elevatorTrim + trimDir * TRIM_RATE * dt, -1, 1);
    }

    // Mixture: hold , to lean and . to enrich; all the way lean is idle cut-off.
    const mixDir = (held.has('Period') ? 1 : 0) - (held.has('Comma') ? 1 : 0);
    if (mixDir !== 0) {
      controls.mixture = clamp(controls.mixture + mixDir * MIXTURE_RATE * dt, 0, 1);
    }
  }

  // ---- Mouse / touch look on the canvas ------------------------------------
  const pointers = new Map();
  let pinch = null;
  let lastTap = null; // { t, x, y } of the previous touch or pen tap, for double-tap view reset

  function pointerDist() {
    const [a, b] = [...pointers.values()];
    return Math.hypot(a.x - b.x, a.y - b.y);
  }

  function onPointerDown(e) {
    if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur?.();
    try {
      canvasEl.setPointerCapture(e.pointerId);
    } catch {
      // Capture can fail for synthetic or already-released pointers; dragging still works.
    }
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, travel: 0, type: e.pointerType || 'mouse' });
    if (pointers.size === 2) {
      for (const p of pointers.values()) p.travel = Infinity; // a pinch is never a click
      pinch = { dist: Math.max(1, pointerDist()), fov: look.fov };
    }
  }

  function onPointerMove(e) {
    const p = pointers.get(e.pointerId);
    if (!p) return;
    const dx = e.clientX - p.x;
    const dy = e.clientY - p.y;
    p.x = e.clientX;
    p.y = e.clientY;
    p.travel += Math.hypot(dx, dy);
    if (pointers.size === 1) {
      if (p.travel < CLICK_SLOP_PX) return; // do not nudge the view while it may still be a click
      const sens = LOOK_SENS[p.type] ?? LOOK_SENS.touch;
      look.yaw = clamp(look.yaw + dx * sens, -LOOK_YAW_MAX, LOOK_YAW_MAX);
      look.pitch = clamp(look.pitch + dy * sens, LOOK_PITCH_MIN, LOOK_PITCH_MAX);
    } else if (pointers.size === 2 && pinch) {
      look.fov = clamp((pinch.fov * pinch.dist) / Math.max(1, pointerDist()), FOV_MIN, FOV_MAX);
    }
  }

  function onPointerUp(e) {
    const p = pointers.get(e.pointerId);
    if (!p) return;
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinch = null;
    if (e.type === 'pointerup' && p.travel < CLICK_SLOP_PX) {
      // Mobile browsers do not reliably fire dblclick, so detect a double tap here.
      if (p.type !== 'mouse') {
        const now = e.timeStamp;
        const tap = { t: now, x: e.clientX, y: e.clientY };
        if (lastTap && now - lastTap.t < DOUBLE_TAP_MS && Math.hypot(tap.x - lastTap.x, tap.y - lastTap.y) < DOUBLE_TAP_PX) {
          lastTap = null;
          trigger('view-reset');
        } else {
          lastTap = tap;
        }
      }
      const rect = canvasEl.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        emit('pointer-click', {
          x: ((e.clientX - rect.left) / rect.width) * 2 - 1,
          y: -(((e.clientY - rect.top) / rect.height) * 2 - 1),
        });
      }
    }
  }

  function onWheel(e) {
    e.preventDefault();
    const d = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
    look.fov = clamp(look.fov + d * 0.03, FOV_MIN, FOV_MAX);
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', releaseAll);
    document.addEventListener('visibilitychange', releaseAll);
  }
  if (canvasEl) {
    canvasEl.style.touchAction = 'none';
    canvasEl.addEventListener('pointerdown', onPointerDown);
    canvasEl.addEventListener('pointermove', onPointerMove);
    canvasEl.addEventListener('pointerup', onPointerUp);
    canvasEl.addEventListener('pointercancel', onPointerUp);
    canvasEl.addEventListener('wheel', onWheel, { passive: false });
    canvasEl.addEventListener('dblclick', () => trigger('view-reset'));
    canvasEl.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  return { controls, look, update, on, resetView, trigger };
}
