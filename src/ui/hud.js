// HTML overlay: start screen, top bar, data overlay, help, ATC sheet, captions,
// toasts, crash/pause overlays and touch flight controls. Styled by hud.css.

const SVG_NS = 'http://www.w3.org/2000/svg';
const QUALITY_KEY = 'flightsim.quality';
const QUALITIES = ['auto', 'high', 'low'];
const CAPTION_LIFETIME_MS = 7000;
const MAX_CAPTIONS = 3;
const STATUS_INTERVAL_MS = 100; // 10 Hz

const COM1_PRESETS = [
  { name: 'Tower', freq: 118.7 },
  { name: 'Ground', freq: 121.7 },
  { name: 'ATIS', freq: 127.05 },
  { name: 'Departure', freq: 120.4 },
];

const ICONS = {
  pause: '<path d="M8 5v14M16 5v14"/>',
  atc: '<rect x="3" y="9" width="18" height="11" rx="2.5"/><path d="M8 9 17 3.5"/><circle cx="9" cy="14.5" r="2.4"/><path d="M15 13h3M15 16.5h3"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.4 9.6a2.7 2.7 0 1 1 3.9 2.4c-.9.5-1.3 1.1-1.3 2"/><path d="M12 17.2v.1"/>',
  soundOn: '<path d="M4 9.5v5h3.5L12.5 19V5L7.5 9.5H4z"/><path d="M16 9.2a4 4 0 0 1 0 5.6M18.6 6.6a8 8 0 0 1 0 10.8"/>',
  soundOff: '<path d="M4 9.5v5h3.5L12.5 19V5L7.5 9.5H4z"/><path d="m16.5 9.5 5 5M21.5 9.5l-5 5"/>',
  view: '<circle cx="12" cy="12" r="3.2"/><path d="M12 3v3.5M12 17.5V21M3 12h3.5M17.5 12H21"/>',
  fullscreen: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  data: '<path d="M5 20v-6M12 20V5M19 20v-10"/>',
  keys: '<rect x="3" y="6" width="18" height="12" rx="2.5"/><path d="M7 10h.01M11 10h.01M15 10h.01M7 14h10"/>',
};

function icon(name) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = ICONS[name];
  return svg;
}

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

function append(parent, ...children) {
  for (const c of children) if (c) parent.append(c);
  return parent;
}

function safeStorage(op, key, value) {
  try {
    if (op === 'get') return window.localStorage.getItem(key);
    window.localStorage.setItem(key, value);
  } catch {
    // Storage can be blocked (private mode, disabled cookies); settings just do not persist.
  }
  return null;
}

const fmtFreq = (f) => (Number.isFinite(f) ? f.toFixed(2) : '---.--');

function speakerRole(speaker = '') {
  const s = speaker.toLowerCase();
  if (/tower/.test(s)) return 'tower';
  if (/ground|clearance|delivery/.test(s)) return 'ground';
  if (/atis/.test(s)) return 'atis';
  if (/depart|approach|center|centre|new york/.test(s)) return 'departure';
  if (/you|pilot|cessna|skyhawk|november|^n\d/.test(s)) return 'pilot';
  return 'other';
}

export function createHud(rootEl, { isTouch = false } = {}) {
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

  const hud = {
    touch: {
      active: false,
      stick: { x: 0, y: 0 },
      throttle: 0,
      throttleDragging: false,
      rudder: 0,
      brakes: false,
    },
    on,
    emit,
    setThrottleDisplay(v) {
      hud.touch.throttle = v; // replaced by the slider's own version when isTouch
    },
  };

  const root = el('div', 'hud pre-start'); // in-game chrome stays hidden behind the start screen
  if (isTouch) root.classList.add('is-touch');
  rootEl.append(root);

  // ---------------------------------------------------------------------------
  // Top bar, data strip, pills, toasts
  // ---------------------------------------------------------------------------
  const stack = el('div', 'top-stack');
  const bar = el('div', 'topbar glass');
  bar.setAttribute('role', 'toolbar');
  bar.setAttribute('aria-label', 'Flight controls');

  const barButtons = {};
  function barButton(action, iconName, label) {
    const b = el('button', 'tb-btn');
    b.type = 'button';
    b.tabIndex = -1; // keep Space free for the brakes
    b.title = label;
    b.setAttribute('aria-label', label);
    b.append(icon(iconName));
    b.addEventListener('click', () => {
      b.blur();
      barClick(action);
    });
    barButtons[action] = b;
    bar.append(b);
    return b;
  }

  function barClick(action) {
    if (action === 'atc') hud.toggleAtc();
    else if (action === 'help') hud.toggleHelp();
    else if (action === 'toggle-data') hud.toggleData();
    else if (action === 'legend') hud.toggleLegend();
    else if (action === 'fullscreen') toggleFullscreen();
    else if (action === 'mute') hud.setMuted(!muted);
    emit(action);
  }

  let muted = false;
  barButton('pause', 'pause', 'Pause (Esc)');
  barButton('atc', 'atc', 'ATC radio (O)');
  barButton('help', 'help', 'Help (H)');
  barButton('mute', 'soundOn', 'Sound on/off');
  barButton('view-reset', 'view', 'Reset view (C)');
  barButton('fullscreen', 'fullscreen', 'Fullscreen');
  barButton('toggle-data', 'data', 'Data overlay (V)');
  barButtons['toggle-data'].setAttribute('aria-pressed', 'false');
  barButton('legend', 'keys', 'Show/hide controls (K)');
  barButtons.legend.setAttribute('aria-pressed', 'false');
  if (isTouch) barButtons.legend.hidden = true;

  const fsTarget = document.documentElement;
  const fsRequest = fsTarget.requestFullscreen || fsTarget.webkitRequestFullscreen;
  const fsAllowed = !!fsRequest && (document.fullscreenEnabled ?? document.webkitFullscreenEnabled ?? false);
  if (!fsAllowed) barButtons.fullscreen.hidden = true;
  function toggleFullscreen() {
    if (!fsAllowed) return;
    const active = document.fullscreenElement || document.webkitFullscreenElement;
    const result = active
      ? (document.exitFullscreen || document.webkitExitFullscreen).call(document)
      : fsRequest.call(fsTarget);
    result?.catch?.(() => {}); // the browser refuses outside a user gesture; nothing to recover
  }

  // Data strip
  const data = el('div', 'datastrip glass');
  data.hidden = true;
  const dataCells = {};
  for (const [key, label] of [
    ['ias', 'IAS kt'],
    ['alt', 'ALT ft'],
    ['hdg', 'HDG°'],
    ['vs', 'VS fpm'],
    ['rpm', 'RPM'],
    ['flaps', 'FLAPS°'],
    ['thr', 'THR %'],
    ['mix', 'MIX %'],
  ]) {
    const cell = el('div', 'ds-cell');
    const val = el('span', 'ds-val', '--');
    cell.append(val, el('span', 'ds-lbl', label));
    dataCells[key] = val;
    data.append(cell);
  }

  // Status pills
  const pillBox = el('div', 'pills');
  const pills = {};
  for (const [key, label, cls, always] of [
    ['park', 'PARKING BRAKE', 'warn', true],
    ['brakes', 'BRAKES', 'warn', false],
    ['eng', 'ENGINE OFF', 'danger', true],
    ['stall', 'STALL', 'danger blink', false],
    ['paused', 'PAUSED', 'info', true],
  ]) {
    const p = el('span', `pill ${cls}`, label);
    p.hidden = true;
    pills[key] = { node: p, always, on: false };
    pillBox.append(p);
  }

  const toasts = el('div', 'toasts');
  toasts.setAttribute('aria-live', 'polite');
  append(stack, bar, data, pillBox, toasts);
  root.append(stack);

  // Keyboard legend (top-left, desktop only). Appended before the splash so the splash covers it.
  const LEGEND_KEY = 'fs-legend-collapsed';
  const LEGEND_ROWS = [
    ['W / S', 'Pitch: hold to move, it stays'],
    ['A / D', 'Roll: hold to move, it stays'],
    ['Q / E', 'Rudder: hold to move, it stays'],
    ['X', 'Centre yoke and rudder'],
    ['← / →', 'Look left / right'],
    ['↑ / ↓', 'Look up / down'],
    ['R / F', 'Throttle (0–9 presets)'],
    ['U / J', 'Elevator trim'],
    ['G / T', 'Flaps down / up'],
    ['Space / P', 'Brakes / parking brake'],
    ['I / M', 'Engine / mixture cut-off'],
    [', / .', 'Mixture lean / rich (hold)'],
    ['O', 'ATC radio'],
    ['C', 'Reset view'],
    ['H / Esc', 'Help / pause'],
  ];
  const YOKE_HALF = 26 - 4; // half of the 52px box minus the dot radius
  const TRIM_HALF = 22;
  const RUDDER_HALF = 25;
  let legendDot = null;
  let legendTick = null;
  let legendRudder = null;
  let legendEl = null;
  if (!isTouch) {
    const legend = el('div', 'keys-legend glass');
    legendEl = legend;
    const head = el('button', 'kl-head');
    head.type = 'button';
    head.append(el('span', null, 'Controls'), el('span', 'kl-hint', 'K hides'), el('span', 'kl-chev', '▾'));
    const stored = safeStorage('get', LEGEND_KEY);
    const setCollapsed = (v) => {
      legend.classList.toggle('collapsed', v);
      head.setAttribute('aria-expanded', String(!v));
    };
    setCollapsed(stored !== null ? stored === '1' : window.innerHeight < 640);
    head.addEventListener('click', () => {
      const v = !legend.classList.contains('collapsed');
      setCollapsed(v);
      safeStorage('set', LEGEND_KEY, v ? '1' : '0');
      head.blur();
    });

    const body = el('div', 'kl-body');
    const rows = el('dl', 'kl-rows');
    for (const [k, d] of LEGEND_ROWS) {
      const dt = el('dt');
      for (const part of k.split(' / ')) dt.append(el('kbd', null, part));
      rows.append(dt, el('dd', null, d));
    }

    legendDot = el('span', 'kl-dot');
    const yoke = el('div', 'kl-yoke');
    yoke.append(legendDot);
    legendTick = el('span', 'kl-tick');
    const trim = el('div', 'kl-trim');
    trim.append(legendTick);
    const yokeCol = el('div', 'kl-col');
    yokeCol.append(yoke, el('span', 'kl-cap', 'Yoke'));
    legendRudder = el('span', 'kl-rtick');
    const rudder = el('div', 'kl-rud');
    rudder.append(legendRudder);
    const rudderCol = el('div', 'kl-col');
    rudderCol.append(rudder, el('span', 'kl-cap', 'Rudder'));
    const trimCol = el('div', 'kl-col');
    trimCol.append(trim, el('span', 'kl-cap', 'Trim'));
    const gauges = el('div', 'kl-gauges');
    gauges.append(yokeCol, rudderCol, trimCol);

    body.append(rows, gauges);
    legend.append(head, body);
    root.append(legend);
  }
  const LEGEND_HIDDEN_KEY = 'fs-legend-hidden';
  hud.setLegendVisible = (v) => {
    if (!legendEl) return;
    const visible = !!v;
    legendEl.hidden = !visible;
    safeStorage('set', LEGEND_HIDDEN_KEY, visible ? '0' : '1');
    barButtons.legend.classList.toggle('active', visible);
    barButtons.legend.setAttribute('aria-pressed', String(visible));
  };
  hud.toggleLegend = () => {
    if (legendEl) hud.setLegendVisible(legendEl.hidden);
  };
  if (legendEl) hud.setLegendVisible(safeStorage('get', LEGEND_HIDDEN_KEY) !== '1');
  const legendLast = { x: NaN, y: NaN, t: NaN, r: NaN };
  function updateLegend(controls) {
    if (!legendDot) return;
    const x = controls?.aileron ?? 0;
    const y = controls?.elevator ?? 0;
    const t = controls?.elevatorTrim ?? 0;
    if (!(Math.abs(x - legendLast.x) <= 0.002 && Math.abs(y - legendLast.y) <= 0.002)) {
      legendLast.x = x;
      legendLast.y = y;
      legendDot.style.transform = `translate(${(x * YOKE_HALF).toFixed(1)}px, ${(y * YOKE_HALF).toFixed(1)}px)`;
    }
    if (!(Math.abs(t - legendLast.t) <= 0.002)) {
      legendLast.t = t;
      legendTick.style.transform = `translateY(${(-t * TRIM_HALF).toFixed(1)}px)`;
    }
    const r = controls?.rudder ?? 0;
    if (!(Math.abs(r - legendLast.r) <= 0.002)) {
      legendLast.r = r;
      legendRudder.style.transform = `translateX(${(r * RUDDER_HALF).toFixed(1)}px)`;
    }
  }

  let dataOn = false;
  function refreshPills() {
    for (const p of Object.values(pills)) p.node.hidden = !(p.on && (p.always || dataOn));
  }
  hud.setDataVisible = (v) => {
    dataOn = !!v;
    data.hidden = !dataOn;
    barButtons['toggle-data'].classList.toggle('active', dataOn);
    barButtons['toggle-data'].setAttribute('aria-pressed', String(dataOn));
    refreshPills();
  };
  hud.toggleData = () => hud.setDataVisible(!dataOn);

  hud.setMuted = (v) => {
    muted = !!v;
    const b = barButtons.mute;
    b.querySelector('svg').innerHTML = ICONS[muted ? 'soundOff' : 'soundOn'];
    b.classList.toggle('active', muted);
  };

  let lastStatus = 0;
  const lastText = {};
  function setText(key, text) {
    if (lastText[key] === text) return;
    lastText[key] = text;
    dataCells[key].textContent = text;
  }
  /** Update readouts and pills. Throttled to 10 Hz; safe to call every frame. */
  hud.setStatus = (state, controls, { paused = false } = {}) => {
    const now = performance.now();
    if (now - lastStatus < STATUS_INTERVAL_MS) return;
    lastStatus = now;
    const out = state?.out ?? {};
    pills.park.on = !!controls?.parkingBrake;
    pills.brakes.on = (controls?.brakes ?? 0) > 0.05;
    pills.eng.on = state?.engine ? !state.engine.running : false;
    pills.stall.on = !!out.stallWarning;
    pills.paused.on = !!paused;
    refreshPills();
    updateLegend(controls);
    if (dataOn) {
      const n = (v, d = 0) => (Number.isFinite(v) ? v.toFixed(d) : '--');
      setText('ias', n(out.iasKt));
      setText('alt', n(Math.round((out.altitudeFt ?? NaN) / 10) * 10));
      setText('hdg', Number.isFinite(out.headingMagDeg) ? String(Math.round(out.headingMagDeg) % 360).padStart(3, '0') : '--');
      setText('vs', Number.isFinite(out.verticalSpeedFpm) ? String(Math.round(out.verticalSpeedFpm / 10) * 10) : '--');
      setText('rpm', n(Math.round((state?.engine?.rpm ?? NaN) / 10) * 10));
      setText('flaps', n(state?.flapsDeg));
      setText('thr', n((controls?.throttle ?? NaN) * 100));
      setText('mix', n((controls?.mixture ?? NaN) * 100));
    }
    if (atcOpen) renderAtcRadio();
  };

  hud.toast = (text, ms = 2400) => {
    const t = el('div', 'toast glass', text);
    toasts.append(t);
    while (toasts.children.length > 3) toasts.firstChild.remove();
    setTimeout(() => {
      t.classList.add('out');
      setTimeout(() => t.remove(), 350);
    }, ms);
  };

  // ---------------------------------------------------------------------------
  // Next-step hint (top-right)
  // ---------------------------------------------------------------------------
  const hint = el('div', 'next-hint glass');
  const hintTitle = el('span', 'nh-title');
  const hintText = el('span', 'nh-text');
  hint.append(hintTitle, hintText);
  hint.hidden = true;
  // Top-right on wide screens; under the top bar when there is no room beside it.
  const narrowHint = window.matchMedia?.('(max-width: 900px)');
  const placeHint = () => (narrowHint?.matches ? bar.after(hint) : root.append(hint));
  narrowHint?.addEventListener?.('change', placeHint);
  placeHint();
  /** Show { title, text } as the next-step hint; null hides it. Only touches the DOM on change. */
  hud.setHint = (h) => {
    hint.hidden = !h;
    if (!h) return;
    if (hintTitle.textContent !== h.title) hintTitle.textContent = h.title;
    if (hintText.textContent !== h.text) hintText.textContent = h.text;
  };

  // ---------------------------------------------------------------------------
  // Captions
  // ---------------------------------------------------------------------------
  const captions = el('div', 'captions');
  captions.setAttribute('aria-live', 'polite');
  root.append(captions);
  hud.showCaption = ({ speaker = '', freqLabel = '', text = '' } = {}) => {
    const c = el('div', `caption glass role-${speakerRole(speaker)}`);
    const who = el('span', 'cap-who', speaker + (freqLabel ? ` · ${freqLabel}` : ''));
    c.append(who, el('span', 'cap-text', text));
    captions.append(c);
    while (captions.children.length > MAX_CAPTIONS) captions.firstChild.remove();
    setTimeout(() => {
      c.classList.add('out');
      setTimeout(() => c.remove(), 500);
    }, CAPTION_LIFETIME_MS);
  };

  // ---------------------------------------------------------------------------
  // Modal helper
  // ---------------------------------------------------------------------------
  function modal(cls, title) {
    const wrap = el('div', `modal ${cls}`);
    wrap.hidden = true;
    const back = el('div', 'modal-back');
    const panel = el('div', 'modal-panel glass');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', title);
    const head = el('div', 'modal-head');
    const h = el('h2', null, title);
    const close = el('button', 'btn ghost small', 'Close');
    close.type = 'button';
    close.tabIndex = -1;
    head.append(h, close);
    const body = el('div', 'modal-body');
    panel.append(head, body);
    wrap.append(back, panel);
    root.append(wrap);
    return { wrap, back, close, body, panel };
  }

  // ---------------------------------------------------------------------------
  // Help panel
  // ---------------------------------------------------------------------------
  const help = modal('help', 'Help');
  let helpOpen = false;
  hud.setHelpOpen = (v) => {
    helpOpen = !!v;
    help.wrap.hidden = !helpOpen;
  };
  hud.toggleHelp = () => hud.setHelpOpen(!helpOpen);
  help.back.addEventListener('click', () => hud.setHelpOpen(false));
  help.close.addEventListener('click', () => {
    help.close.blur();
    hud.setHelpOpen(false);
  });

  function section(parent, title, node, cls) {
    const s = el('section', `help-sec ${cls ?? ''}`);
    s.append(el('h3', null, title), node);
    parent.append(s);
    return s;
  }
  function keyTable(rows) {
    const t = el('dl', 'keys');
    for (const [k, d] of rows) {
      const dt = el('dt');
      for (const part of k.split(' / ')) dt.append(el('kbd', null, part));
      t.append(dt, el('dd', null, d));
    }
    return t;
  }

  const checklist = el('ol', 'checklist');
  for (const step of [
    'Call the tower first using ATC (O) and ask for the clearance.',
    'Release the parking brake (P).',
    'Apply full throttle (R, or press 0).',
    'Keep the centreline with the rudder (Q / E).',
    'Rotate at 55 KIAS: ease back on the yoke.',
    'Climb at 74 KIAS (Vy), flaps up.',
  ]) {
    checklist.append(el('li', null, step));
  }

  const keyboard = keyTable([
    ['W / S', 'Pitch: hold to move the yoke; it stays where you leave it'],
    ['A / D', 'Roll: hold to move the yoke; it stays'],
    ['X', 'Centre the yoke and rudder'],
    ['← / →', 'Look left / right (hold; the view stays)'],
    ['↑ / ↓', 'Look up / down'],
    ['Q / E', 'Rudder: hold to move the pedals; they stay where you leave them'],
    ['R / F', 'Throttle up / down (also PgUp PgDn, + −)'],
    ['1 – 9 / 0', 'Throttle 10–90 % / 100 %. Shift+F = idle'],
    ['G / T', 'Flaps down / up (also ] [)'],
    ['U / J', 'Trim nose up / down (also Home End)'],
    ['Space', 'Wheel brakes (hold)'],
    ['P', 'Parking brake'],
    ['I / M', 'Engine start-stop / mixture full rich or idle cut-off'],
    [', / .', 'Mixture: hold to lean / enrich (starts full rich)'],
    ['O / `', 'ATC radio: power switch, tuning and calls'],
    ['C', 'Reset view (or double-click / double-tap)'],
    ['V', 'Data overlay'],
    ['K', 'Show or hide the controls list'],
    ['H', 'This help'],
    ['Esc', 'Pause'],
  ]);

  const touchList = keyTable([
    ['Left pad', 'Yoke: drag down to pull up, up to push down, sideways to roll'],
    ['Right slider', 'Throttle (stays where you leave it)'],
    ['◀ ▶ pedals', 'Rudder (hold)'],
    ['BRAKE', 'Wheel brakes (hold)'],
    ['Flaps / Trim', 'Tap to step flaps or trim the nose'],
    ['PARK / ENG', 'Parking brake, engine start or stop'],
    ['Drag / pinch', 'Look around (the view stays where you leave it), pinch to zoom, double-tap to reset'],
  ]);
  const pad = keyTable([
    ['Left stick', 'Roll and pitch'],
    ['Right stick', 'Rudder'],
    ['RT / LT', 'Throttle up / down'],
    ['A / B', 'Flaps down / up'],
    ['X', 'Parking brake'],
    ['LB + RB', 'Wheel brakes'],
  ]);
  const freqs = el('dl', 'keys freqs');
  for (const p of COM1_PRESETS) {
    freqs.append(el('dt', null, p.name), el('dd', null, `${fmtFreq(p.freq)} MHz`));
  }

  const helpBody = help.body;
  section(helpBody, 'First flight', checklist, 'first');
  if (isTouch) {
    section(helpBody, 'Touch controls', touchList);
    section(helpBody, 'Keyboard', keyboard);
  } else {
    section(helpBody, 'Keyboard and mouse', keyboard);
    section(helpBody, 'Touch controls', touchList);
  }
  section(helpBody, 'Gamepad', pad);
  section(helpBody, 'ATC frequencies', freqs);

  // ---------------------------------------------------------------------------
  // ATC sheet
  // ---------------------------------------------------------------------------
  const atc = modal('atc', 'ATC radio');
  atc.panel.classList.add('sheet');
  let atcOpen = false;
  let avionics = null;
  let atcSelect = () => {};

  const radioBox = el('div', 'radio');
  const radioActive = el('div', 'rd rd-active');
  const radioStandby = el('div', 'rd rd-standby');
  const swapBtn = el('button', 'btn small swap', 'Swap ⇄');
  swapBtn.type = 'button';
  swapBtn.tabIndex = -1;
  const powerBtn = el('button', 'btn small radio-power');
  powerBtn.type = 'button';
  powerBtn.tabIndex = -1;
  const activeVal = el('b', null, '---.--');
  const standbyVal = el('b', null, '---.--');
  radioActive.append(el('span', 'rd-lbl', 'COM1 active'), activeVal);
  radioStandby.append(el('span', 'rd-lbl', 'COM1 standby'), standbyVal);
  radioBox.append(radioActive, swapBtn, radioStandby);

  const presetBox = el('div', 'chips');
  const presetButtons = COM1_PRESETS.map((p) => {
    const b = el('button', 'chip');
    b.type = 'button';
    b.tabIndex = -1;
    b.append(el('span', null, p.name), el('small', null, fmtFreq(p.freq)));
    b.addEventListener('click', () => {
      b.blur();
      emit('com1-standby', p.freq);
      setTimeout(renderAtcRadio, 30);
    });
    presetBox.append(b);
    return b;
  });
  powerBtn.addEventListener('click', () => {
    powerBtn.blur();
    emit('radio-power');
    setTimeout(renderAtcRadio, 30);
  });
  swapBtn.addEventListener('click', () => {
    swapBtn.blur();
    emit('com1-swap');
    setTimeout(renderAtcRadio, 30);
  });

  const callBox = el('div', 'calls');
  const callEmpty = el('p', 'muted', 'No radio calls available right now.');
  callBox.append(callEmpty);

  const atcRadioCol = el('div', 'atc-col');
  const radioHead = el('div', 'atc-radio-head');
  append(radioHead, el('h3', 'sub', 'Radio'), powerBtn);
  append(atcRadioCol, radioHead, radioBox, el('h3', 'sub', 'Tune COM1 standby'), presetBox);
  const atcCallsCol = el('div', 'atc-col');
  append(atcCallsCol, el('h3', 'sub', 'Radio calls'), callBox);
  atc.body.classList.add('atc-body');
  atc.body.append(atcRadioCol, atcCallsCol);

  function renderAtcRadio() {
    const com1 = avionics?.com1;
    const on = !!avionics?.radioOn;
    powerBtn.textContent = on ? 'Radio on' : 'Radio off';
    powerBtn.setAttribute('aria-pressed', String(on));
    powerBtn.classList.toggle('on', on);
    radioBox.classList.toggle('off', !on);
    activeVal.textContent = on ? fmtFreq(com1?.active) : '---.--';
    standbyVal.textContent = on ? fmtFreq(com1?.standby) : '---.--';
    callEmpty.textContent = on
      ? 'No radio calls available right now.'
      : 'The radio is off. Switch it on to hear ATC and make calls.';
    COM1_PRESETS.forEach((p, i) => {
      presetButtons[i].classList.toggle('on', !!com1 && Math.abs(com1.standby - p.freq) < 0.005);
      presetButtons[i].classList.toggle('live', !!com1 && Math.abs(com1.active - p.freq) < 0.005);
    });
  }
  hud.setAvionics = (a) => {
    avionics = a;
    renderAtcRadio();
  };
  hud.setAtcCalls = (list = [], onSelect) => {
    if (onSelect) atcSelect = onSelect;
    callBox.textContent = '';
    if (!list.length) {
      callBox.append(callEmpty);
      return;
    }
    for (const call of list) {
      const b = el('button', 'btn call', call.label);
      b.type = 'button';
      b.tabIndex = -1;
      b.addEventListener('click', () => {
        b.blur();
        hud.setAtcOpen(false);
        atcSelect(call.id);
      });
      callBox.append(b);
    }
  };
  hud.setAtcOpen = (v) => {
    atcOpen = !!v;
    atc.wrap.hidden = !atcOpen;
    if (atcOpen) renderAtcRadio();
  };
  hud.toggleAtc = () => hud.setAtcOpen(!atcOpen);
  atc.back.addEventListener('click', () => hud.setAtcOpen(false));
  atc.close.addEventListener('click', () => {
    atc.close.blur();
    hud.setAtcOpen(false);
  });

  hud.closeOverlays = () => {
    const was = helpOpen || atcOpen;
    hud.setHelpOpen(false);
    hud.setAtcOpen(false);
    return was;
  };
  hud.isModalOpen = () => helpOpen || atcOpen;
  // Escape closes the help or ATC panel first; it must not also pause.
  window.addEventListener(
    'keydown',
    (e) => {
      if (e.code === 'Escape' && hud.closeOverlays()) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    },
    true,
  );

  // ---------------------------------------------------------------------------
  // Pause and crash overlays
  // ---------------------------------------------------------------------------
  const pauseOv = el('div', 'overlay pause');
  pauseOv.hidden = true;
  const pausePanel = el('div', 'overlay-panel glass');
  const resume = el('button', 'btn primary', 'Resume');
  resume.type = 'button';
  resume.addEventListener('click', () => {
    resume.blur();
    emit('pause');
  });
  append(pausePanel, el('h2', null, 'Paused'), el('p', 'muted', 'Press Esc or tap Resume to keep flying.'), resume);
  pauseOv.append(pausePanel);
  root.append(pauseOv);
  hud.setPaused = (v) => {
    pauseOv.hidden = !v;
    barButtons.pause.classList.toggle('active', !!v);
    pills.paused.on = !!v;
    refreshPills();
  };

  const crashOv = el('div', 'overlay crash');
  crashOv.hidden = true;
  const crashPanel = el('div', 'overlay-panel glass');
  const crashReason = el('p', 'muted');
  const restart = el('button', 'btn primary', 'Fly again');
  restart.type = 'button';
  let crashCb = null;
  restart.addEventListener('click', () => {
    const cb = crashCb;
    hud.hideCrash();
    cb?.();
  });
  append(crashPanel, el('h2', null, 'Crashed'), crashReason, restart);
  crashOv.append(crashPanel);
  root.append(crashOv);
  hud.showCrash = (reason, onRestart) => {
    crashReason.textContent = reason || 'The aircraft was destroyed.';
    crashCb = onRestart;
    crashOv.hidden = false;
    hud.closeOverlays();
  };
  hud.hideCrash = () => {
    crashOv.hidden = true;
    crashCb = null;
  };

  // ---------------------------------------------------------------------------
  // Portrait hint (touch only)
  // ---------------------------------------------------------------------------
  if (isTouch) {
    const hint = el('div', 'portrait-hint glass', 'Rotate for the best view');
    hint.setAttribute('role', 'status');
    root.append(hint);
  }

  // ---------------------------------------------------------------------------
  // Touch controls
  // ---------------------------------------------------------------------------
  if (isTouch) buildTouchControls();

  function buildTouchControls() {
    const layer = el('div', 'touch');
    layer.addEventListener('contextmenu', (e) => e.preventDefault());
    const touch = hud.touch;
    let padPointer = null;
    let leverPointer = null;
    const refreshActive = () => {
      touch.active = padPointer !== null || leverPointer !== null;
    };

    // Yoke pad
    const yoke = el('div', 'yoke');
    yoke.append(el('i', 'yoke-ring'), el('i', 'yoke-h'), el('i', 'yoke-v'));
    const knob = el('div', 'yoke-knob');
    yoke.append(knob, el('span', 'tc-tag top', 'PULL ▼'));
    function setStick(e) {
      const r = yoke.getBoundingClientRect();
      const knobR = knob.offsetWidth / 2;
      const reach = Math.max(1, r.width / 2 - knobR);
      let dx = (e.clientX - (r.left + r.width / 2)) / reach;
      let dy = (e.clientY - (r.top + r.height / 2)) / reach;
      const m = Math.hypot(dx, dy);
      if (m > 1) {
        dx /= m;
        dy /= m;
      }
      touch.stick.x = dx;
      touch.stick.y = dy; // finger down = pull = +1
      knob.style.transform = `translate(${dx * reach}px, ${dy * reach}px)`;
    }
    function endStick() {
      padPointer = null;
      touch.stick.x = 0;
      touch.stick.y = 0;
      knob.style.transform = '';
      yoke.classList.remove('down');
      refreshActive();
    }
    yoke.addEventListener('pointerdown', (e) => {
      if (padPointer !== null) return;
      e.preventDefault();
      padPointer = e.pointerId;
      yoke.setPointerCapture(e.pointerId);
      yoke.classList.add('down');
      refreshActive();
      setStick(e);
    });
    yoke.addEventListener('pointermove', (e) => {
      if (e.pointerId === padPointer) setStick(e);
    });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      yoke.addEventListener(type, (e) => {
        if (e.pointerId === padPointer) endStick();
      });
    }

    // Throttle lever
    const lever = el('div', 'lever');
    const track = el('div', 'lever-track');
    const fill = el('i', 'lever-fill');
    const thumb = el('div', 'lever-thumb');
    const levLabel = el('span', 'lever-label', 'THR');
    const levPct = el('span', 'lever-pct', '0%');
    track.append(fill, thumb);
    lever.append(levLabel, track, levPct);
    function drawThrottle(v) {
      lever.style.setProperty('--v', String(v));
      levPct.textContent = `${Math.round(v * 100)}%`;
    }
    function setLever(e) {
      const r = track.getBoundingClientRect();
      const th = thumb.offsetHeight;
      const span = Math.max(1, r.height - th);
      const v = Math.min(1, Math.max(0, (r.bottom - th / 2 - e.clientY) / span));
      touch.throttle = v;
      drawThrottle(v);
    }
    lever.addEventListener('pointerdown', (e) => {
      if (leverPointer !== null) return;
      e.preventDefault();
      leverPointer = e.pointerId;
      touch.throttleDragging = true;
      lever.setPointerCapture(e.pointerId);
      lever.classList.add('down');
      refreshActive();
      setLever(e);
    });
    lever.addEventListener('pointermove', (e) => {
      if (e.pointerId === leverPointer) setLever(e);
    });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      lever.addEventListener(type, (e) => {
        if (e.pointerId !== leverPointer) return;
        leverPointer = null;
        touch.throttleDragging = false;
        lever.classList.remove('down');
        refreshActive();
      });
    }
    hud.setThrottleDisplay = (v) => {
      const c = Math.min(1, Math.max(0, v));
      if (!touch.throttleDragging) touch.throttle = c;
      drawThrottle(touch.throttleDragging ? touch.throttle : c);
    };
    drawThrottle(0);

    // Hold buttons
    function holdButton(label, cls, onChange) {
      const b = el('button', `tc-btn hold ${cls}`);
      b.type = 'button';
      b.tabIndex = -1;
      b.innerHTML = label;
      let id = null;
      b.addEventListener('pointerdown', (e) => {
        if (id !== null) return;
        e.preventDefault();
        id = e.pointerId;
        b.setPointerCapture(e.pointerId);
        b.classList.add('down');
        onChange(true);
      });
      for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
        b.addEventListener(type, (e) => {
          if (e.pointerId !== id) return;
          id = null;
          b.classList.remove('down');
          onChange(false);
        });
      }
      return b;
    }
    let rudL = false;
    let rudR = false;
    const syncRudder = () => {
      touch.rudder = (rudR ? 1 : 0) - (rudL ? 1 : 0);
    };
    const pedalL = holdButton('<span>◀</span><small>RUDDER</small>', 'pedal', (d) => {
      rudL = d;
      syncRudder();
    });
    const pedalR = holdButton('<span>▶</span><small>RUDDER</small>', 'pedal', (d) => {
      rudR = d;
      syncRudder();
    });
    const brake = holdButton('BRAKE', 'brake', (d) => {
      touch.brakes = d;
    });

    // Tap buttons
    function tapButton(label, action, cls = '') {
      const b = el('button', `tc-btn tap ${cls}`);
      b.type = 'button';
      b.tabIndex = -1;
      b.textContent = label;
      b.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        b.classList.add('down');
        emit(action);
      });
      for (const type of ['pointerup', 'pointercancel', 'pointerleave']) {
        b.addEventListener(type, () => b.classList.remove('down'));
      }
      return b;
    }

    const left = el('div', 'tc-left');
    const leftBtns = el('div', 'tc-grid');
    append(
      leftBtns,
      tapButton('Flaps ▲', 'flaps-up'),
      tapButton('Flaps ▼', 'flaps-down'),
      tapButton('Trim ▲', 'trim-up'),
      tapButton('Trim ▼', 'trim-down'),
      tapButton('Lean', 'mixture-lean'),
      tapButton('Rich', 'mixture-rich'),
    );
    append(left, leftBtns, yoke);

    const right = el('div', 'tc-right');
    const rightCol = el('div', 'tc-col');
    const row1 = el('div', 'tc-row');
    append(row1, tapButton('PARK', 'parking-brake', 'park'), tapButton('ENG', 'engine-toggle', 'eng'));
    const row3 = el('div', 'tc-row');
    append(row3, pedalL, pedalR);
    append(rightCol, row1, brake, row3);
    append(right, rightCol, lever);

    append(layer, left, right);
    root.append(layer);
  }

  // ---------------------------------------------------------------------------
  // Start / loading screen
  // ---------------------------------------------------------------------------
  const splash = el('div', 'splash');
  const scroll = el('div', 'sp-scroll');
  const card = el('div', 'sp-card glass');
  const head = el('div', 'sp-head');
  const title = el('h1', 'sp-title', 'Flight Simulator');
  const sub = el('p', 'sp-sub', 'Cessna 172 Skyhawk · New York LaGuardia (KLGA) · Runway 31');
  head.append(title, sub);

  const loadBox = el('div', 'sp-load');
  const barOuter = el('div', 'sp-bar');
  barOuter.setAttribute('role', 'progressbar');
  barOuter.setAttribute('aria-valuemin', '0');
  barOuter.setAttribute('aria-valuemax', '100');
  const barFill = el('i');
  barOuter.append(barFill);
  const statusText = el('p', 'sp-status', 'Loading…');
  const startBtn = el('button', 'btn primary big', 'Start flying');
  startBtn.type = 'button';
  startBtn.disabled = true;

  const qualityRow = el('label', 'sp-quality');
  qualityRow.append(el('span', null, 'Graphics'));
  const select = el('select');
  for (const q of QUALITIES) {
    const o = el('option', null, q[0].toUpperCase() + q.slice(1));
    o.value = q;
    select.append(o);
  }
  const stored = safeStorage('get', QUALITY_KEY);
  select.value = QUALITIES.includes(stored) ? stored : 'auto';
  select.addEventListener('change', () => safeStorage('set', QUALITY_KEY, select.value));
  qualityRow.append(select);
  hud.getQuality = () => (QUALITIES.includes(select.value) ? select.value : 'auto');

  append(loadBox, barOuter, statusText, el('div', 'sp-actions'));
  loadBox.lastChild.append(startBtn, qualityRow);

  const summary = el('ul', 'sp-controls');
  const summaryItems = isTouch
    ? [
        ['Left pad', 'yoke'],
        ['Right slider', 'throttle'],
        ['Pedals', 'rudder'],
        ['Drag scene', 'look around, double-tap resets'],
      ]
    : [
        ['W S A D', 'yoke: hold to move, X centres'],
        ['Q E', 'rudder'],
        ['R F', 'throttle'],
        ['P', 'parking brake'],
        ['O', 'ATC radio'],
        ['H', 'help'],
      ];
  for (const [k, d] of summaryItems) {
    const li = el('li');
    li.append(el('kbd', null, k), el('span', null, d));
    summary.append(li);
  }

  const left = el('div', 'sp-col');
  append(left, head, loadBox);
  const rightCol = el('div', 'sp-col side');
  append(rightCol, el('h3', 'sub', 'Controls'), summary);
  append(card, left, rightCol);
  scroll.append(card);
  append(splash, scroll);
  root.append(splash);

  let ready = false;
  let startCb = null;
  hud.setProgress = (fraction, label) => {
    const f = Math.min(1, Math.max(0, Number.isFinite(fraction) ? fraction : 0));
    barFill.style.transform = `scaleX(${f})`;
    barOuter.setAttribute('aria-valuenow', String(Math.round(f * 100)));
    if (label !== undefined && !ready) statusText.textContent = label;
  };
  hud.setReady = () => {
    ready = true;
    startBtn.disabled = false;
    barFill.style.transform = 'scaleX(1)';
    statusText.textContent = 'Ready for departure';
    splash.classList.add('ready');
    startBtn.focus({ preventScroll: true });
  };
  // main.js calls this once the scene renders behind the start screen.
  hud.setLive = () => splash.classList.add('live');
  hud.onStart = (cb) => {
    startCb = cb;
  };
  hud.isSplashVisible = () => !splash.hidden && !splash.classList.contains('leaving');
  startBtn.addEventListener('click', () => {
    if (!ready || splash.classList.contains('leaving')) return;
    startBtn.blur();
    splash.classList.add('leaving');
    root.classList.remove('pre-start');
    setTimeout(() => {
      splash.hidden = true;
    }, 500);
    startCb?.();
  });

  hud.setMuted(false);
  return hud;
}
