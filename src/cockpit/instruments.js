// Analog steam-gauge faces for a late-1990s Cessna 172SP panel, drawn with the 2D canvas
// API onto THREE.CanvasTextures. Static artwork (face, arcs, numerals, bezel) is rendered once
// per gauge; each redraw only blits it and paints the moving parts plus the glass overlay.
//
// Angles are in radians, 0 at 12 o'clock, clockwise positive. Nothing here touches `document`
// until the Instruments constructor runs, so the pure helpers import cleanly under Node.
import * as THREE from 'three';
import { FIELD_ELEVATION_FT, project, trueToMagnetic } from '../world/geo.js';
import { WEATHER } from '../sim/weather.js';

const DEG = Math.PI / 180;
const TAU = Math.PI * 2;
const MPH_PER_KT = 1.15078;
const VOR_LGA = project(40.78389, -73.86817);
const VOR_LGA_FREQ = 113.1;
const MAX_REDRAW_HZ = 30;

const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const mod = (x, n) => ((x % n) + n) % n;
const wrap180 = (d) => mod(d + 180, 360) - 180;
const num = (x, d = 0) => (Number.isFinite(x) ? x : d);

function interp(table, x) {
  if (x <= table[0][0]) return table[0][1];
  for (let i = 1; i < table.length; i++) {
    if (x <= table[i][0]) {
      const [x0, y0] = table[i - 1];
      const [x1, y1] = table[i];
      return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
    }
  }
  return table[table.length - 1][1];
}

// ---------------------------------------------------------------------------------------
// Pure value -> needle-angle mappings
// ---------------------------------------------------------------------------------------

// Knots -> degrees clockwise from 12 o'clock. Non-linear like the real dial: 0..40 kt is
// compressed, then the scale opens up; roughly 306 degrees in total.
const ASI_TABLE = [
  [0, -160],
  [40, -130],
  [60, -92],
  [80, -52],
  [100, -8],
  [120, 36],
  [140, 78],
  [160, 118],
  [180, 146],
];

export function asiAngle(kt) {
  return interp(ASI_TABLE, clamp(num(kt), 0, 180)) * DEG;
}

export function altAngles(ft) {
  const f = num(ft);
  return {
    hundreds: (mod(f, 1000) / 1000) * TAU,
    thousands: (mod(f, 10000) / 10000) * TAU,
    tenThousands: (mod(f, 100000) / 100000) * TAU,
  };
}

// Degrees away from the 9 o'clock zero mark, per magnitude of climb/descent rate.
const VSI_TABLE = [
  [0, 0],
  [500, 48],
  [1000, 92],
  [1500, 133],
  [2000, 168],
  [2200, 174],
];

export function vsiAngle(fpm) {
  const v = num(fpm);
  const off = interp(VSI_TABLE, Math.min(Math.abs(v), 2200));
  return -Math.PI / 2 + Math.sign(v) * off * DEG;
}

export function tachAngle(rpm) {
  return (clamp(num(rpm), 0, 3600) / 3500 * 270 - 135) * DEG;
}

// Position (world metres) and OBS course (degrees magnetic) -> radial from the LGA VOR,
// needle deflection (degrees, positive = needle right) and the TO/FROM sense.
export function vorRadialAndDeviation(x, z, obsDeg) {
  const dx = num(x) - VOR_LGA.x;
  const dNorth = -(num(z) - VOR_LGA.z);
  const radialTrue = mod(Math.atan2(dx, dNorth) / DEG, 360);
  const radialMagDeg = trueToMagnetic(radialTrue);
  const off = wrap180(radialMagDeg - num(obsDeg));
  if (Math.abs(off) <= 90) {
    // On the outbound side of the station for this course: FROM, course line ahead of us.
    return { radialMagDeg, deviationDeg: -off, toFrom: 'FROM' };
  }
  return { radialMagDeg, deviationDeg: wrap180(radialMagDeg - (num(obsDeg) + 180)), toFrom: 'TO' };
}

// ---------------------------------------------------------------------------------------
// Drawing primitives (unit coordinates: the gauge centre is 0,0 and the canvas edge is +-1)
// ---------------------------------------------------------------------------------------

const FONT = '"Helvetica Neue", Helvetica, Arial, "Liberation Sans", sans-serif';
const WHITE = '#f4f4ef';
const FACE = 0.8;

const polar = (a, r) => [Math.sin(a) * r, -Math.cos(a) * r];
const ca = (a) => a - Math.PI / 2; // 12-o'clock clockwise angle -> canvas arc angle

function rrect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function circ(ctx, x, y, r) {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
}

// Condensed sans text in unit coordinates. Sizes are fractions of the gauge radius.
function txt(ctx, s, x, y, size, o = {}) {
  const R = ctx.canvas.width / 2;
  ctx.save();
  ctx.translate(x, y);
  if (o.rot) ctx.rotate(o.rot);
  ctx.scale((o.squeeze ?? 0.86) / R, 1 / R);
  ctx.font = `${o.weight || 'bold'} ${size * R}px ${FONT}`;
  ctx.textAlign = o.align || 'center';
  ctx.textBaseline = o.base || 'middle';
  ctx.fillStyle = o.color || WHITE;
  ctx.fillText(s, 0, 0);
  ctx.restore();
}

function tick(ctx, a, r0, r1, w, color = WHITE) {
  const [x0, y0] = polar(a, r0);
  const [x1, y1] = polar(a, r1);
  ctx.strokeStyle = color;
  ctx.lineWidth = w;
  ctx.lineCap = 'butt';
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.stroke();
}

function arc(ctx, r, a0, a1, w, color) {
  ctx.strokeStyle = color;
  ctx.lineWidth = w;
  ctx.lineCap = 'butt';
  ctx.beginPath();
  ctx.arc(0, 0, r, ca(a0), ca(a1));
  ctx.stroke();
}

function screw(ctx, x, y, r, rot) {
  ctx.save();
  ctx.translate(x, y);
  ctx.fillStyle = 'rgba(0,0,0,0.5)';
  circ(ctx, r * 0.25, r * 0.3, r * 1.05);
  ctx.fill();
  const g = ctx.createRadialGradient(-r * 0.35, -r * 0.35, 0, 0, 0, r);
  g.addColorStop(0, '#c9ccd1');
  g.addColorStop(0.5, '#80838a');
  g.addColorStop(1, '#2b2d31');
  ctx.fillStyle = g;
  circ(ctx, 0, 0, r);
  ctx.fill();
  ctx.strokeStyle = 'rgba(0,0,0,0.7)';
  ctx.lineWidth = r * 0.12;
  ctx.stroke();
  ctx.rotate(rot);
  ctx.lineCap = 'butt';
  ctx.strokeStyle = '#0c0c0d';
  ctx.lineWidth = r * 0.24;
  ctx.beginPath();
  ctx.moveTo(-r * 0.72, 0);
  ctx.lineTo(r * 0.72, 0);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(255,255,255,0.28)';
  ctx.lineWidth = r * 0.08;
  ctx.beginPath();
  ctx.moveTo(-r * 0.6, r * 0.17);
  ctx.lineTo(r * 0.6, r * 0.17);
  ctx.stroke();
  ctx.restore();
}

// Mounting flange, four corner screws and the machined bezel ring. Face drawn on top.
function drawBezel(ctx, F = FACE) {
  let g = ctx.createLinearGradient(-1, -1, 1, 1);
  g.addColorStop(0, '#2b2c2f');
  g.addColorStop(0.5, '#161719');
  g.addColorStop(1, '#0c0c0d');
  ctx.fillStyle = g;
  ctx.fillRect(-1, -1, 2, 2);
  ctx.lineWidth = 0.012;
  ctx.strokeStyle = 'rgba(255,255,255,0.10)';
  rrect(ctx, -0.985, -0.985, 1.97, 1.97, 0.06);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(0,0,0,0.6)';
  rrect(ctx, -0.955, -0.955, 1.91, 1.91, 0.05);
  ctx.stroke();
  screw(ctx, -0.865, -0.865, 0.052, 0.5);
  screw(ctx, 0.865, -0.865, 0.052, 2.3);
  screw(ctx, -0.865, 0.865, 0.052, 1.2);
  screw(ctx, 0.865, 0.865, 0.052, 0.2);

  ctx.fillStyle = 'rgba(0,0,0,0.55)';
  circ(ctx, 0.015, 0.03, 0.945);
  ctx.fill();
  g = ctx.createLinearGradient(-0.7, -0.7, 0.7, 0.7);
  g.addColorStop(0, '#6d7075');
  g.addColorStop(0.25, '#2a2c30');
  g.addColorStop(0.5, '#0f1012');
  g.addColorStop(0.75, '#26282c');
  g.addColorStop(1, '#55585d');
  ctx.fillStyle = g;
  circ(ctx, 0, 0, 0.93);
  ctx.fill();
  g = ctx.createLinearGradient(-0.7, -0.7, 0.7, 0.7);
  g.addColorStop(0, '#08080a');
  g.addColorStop(0.5, '#1a1b1e');
  g.addColorStop(1, '#4b4e53');
  ctx.fillStyle = g;
  circ(ctx, 0, 0, 0.865);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.35)';
  ctx.lineWidth = 0.008;
  ctx.beginPath();
  ctx.arc(0, 0, 0.918, ca(-140 * DEG), ca(-35 * DEG));
  ctx.stroke();
  ctx.fillStyle = '#000';
  circ(ctx, 0, 0, F + 0.012);
  ctx.fill();

  g = ctx.createRadialGradient(-0.08, -0.1, 0, 0, 0, F * 1.1);
  g.addColorStop(0, '#1b1c1e');
  g.addColorStop(0.6, '#111214');
  g.addColorStop(1, '#050506');
  ctx.fillStyle = g;
  circ(ctx, 0, 0, F);
  ctx.fill();
}

// Soft glare, edge vignette and a faint second reflection, clipped to the glass.
function drawGlass(ctx, F = FACE) {
  ctx.save();
  circ(ctx, 0, 0, F + 0.012);
  ctx.clip();
  let g = ctx.createRadialGradient(0, 0, F * 0.78, 0, 0, F + 0.012);
  g.addColorStop(0, 'rgba(0,0,0,0)');
  g.addColorStop(1, 'rgba(0,0,0,0.42)');
  ctx.fillStyle = g;
  ctx.fillRect(-1, -1, 2, 2);
  ctx.rotate(-0.55);
  g = ctx.createLinearGradient(0, -F * 0.95, 0, -F * 0.1);
  g.addColorStop(0, 'rgba(255,255,255,0.20)');
  g.addColorStop(1, 'rgba(255,255,255,0.01)');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.ellipse(0, -F * 0.52, F * 0.8, F * 0.44, 0, 0, TAU);
  ctx.fill();
  ctx.rotate(0.55);
  g = ctx.createRadialGradient(F * 0.45, F * 0.5, 0, F * 0.45, F * 0.5, F * 0.5);
  g.addColorStop(0, 'rgba(255,255,255,0.07)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(-1, -1, 2, 2);
  ctx.restore();
}

function hub(ctx, r = 0.065) {
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.55)';
  ctx.shadowBlur = 0.03 * (ctx.canvas.width / 2);
  ctx.shadowOffsetY = 0.02 * (ctx.canvas.width / 2);
  const g = ctx.createRadialGradient(-r * 0.35, -r * 0.4, 0, 0, 0, r);
  g.addColorStop(0, '#9a9da3');
  g.addColorStop(0.6, '#2c2d30');
  g.addColorStop(1, '#0d0d0f');
  ctx.fillStyle = g;
  circ(ctx, 0, 0, r);
  ctx.fill();
  ctx.restore();
}

function drawNeedle(ctx, ang, len, o = {}) {
  const { tail = 0.12, w = 0.028, tipW = 0.008, color = WHITE } = o;
  const R = ctx.canvas.width / 2;
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.55)';
  ctx.shadowBlur = 0.03 * R;
  ctx.shadowOffsetX = 0.02 * R;
  ctx.shadowOffsetY = 0.035 * R;
  ctx.rotate(ang);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(-w, tail);
  ctx.lineTo(-tipW, -len);
  ctx.lineTo(tipW, -len);
  ctx.lineTo(w, tail);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function knob(ctx, x, y, r, rot = 0) {
  ctx.save();
  ctx.translate(x, y);
  ctx.fillStyle = 'rgba(0,0,0,0.5)';
  circ(ctx, r * 0.12, r * 0.2, r * 1.04);
  ctx.fill();
  let g = ctx.createRadialGradient(-r * 0.3, -r * 0.3, 0, 0, 0, r);
  g.addColorStop(0, '#6b6e73');
  g.addColorStop(0.6, '#2a2b2e');
  g.addColorStop(1, '#0e0e10');
  ctx.fillStyle = g;
  circ(ctx, 0, 0, r);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.22)';
  ctx.lineWidth = r * 0.07;
  for (let i = 0; i < 28; i++) {
    const a = (i / 28) * TAU;
    ctx.beginPath();
    ctx.moveTo(Math.cos(a) * r * 0.86, Math.sin(a) * r * 0.86);
    ctx.lineTo(Math.cos(a) * r * 0.98, Math.sin(a) * r * 0.98);
    ctx.stroke();
  }
  g = ctx.createRadialGradient(-r * 0.25, -r * 0.3, 0, 0, 0, r * 0.7);
  g.addColorStop(0, '#45474c');
  g.addColorStop(1, '#141517');
  ctx.fillStyle = g;
  circ(ctx, 0, 0, r * 0.7);
  ctx.fill();
  ctx.rotate(rot);
  ctx.strokeStyle = '#e8e8e4';
  ctx.lineWidth = r * 0.11;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(0, -r * 0.18);
  ctx.lineTo(0, -r * 0.6);
  ctx.stroke();
  ctx.restore();
}

// Rotating compass/OBS card artwork shared by the heading indicator and the CDI.
function drawCard(ctx, { numR = 0.58, numSize = 0.13, letterSize = 0.16 } = {}) {
  const outer = 0.79;
  for (let d = 0; d < 360; d += 5) {
    const a = d * DEG;
    if (d % 30 === 0) tick(ctx, a, outer - 0.09, outer, 0.014);
    else if (d % 10 === 0) tick(ctx, a, outer - 0.06, outer, 0.01);
    else tick(ctx, a, outer - 0.035, outer, 0.007);
  }
  const letters = { 0: 'N', 90: 'E', 180: 'S', 270: 'W' };
  for (let d = 0; d < 360; d += 30) {
    const letter = letters[d];
    ctx.save();
    ctx.rotate(d * DEG);
    txt(ctx, letter ?? String(d / 10), 0, -numR, letter ? letterSize : numSize);
    ctx.restore();
  }
}

// Miniature top-view airplane, drawn pointing up.
function drawTopAirplane(ctx, scale = 1, color = '#f4f4ef') {
  ctx.save();
  ctx.scale(scale, scale);
  ctx.fillStyle = color;
  ctx.shadowColor = 'rgba(0,0,0,0.6)';
  ctx.shadowBlur = 0.02 * (ctx.canvas.width / 2);
  ctx.shadowOffsetY = 0.02 * (ctx.canvas.width / 2);
  ctx.beginPath();
  ctx.moveTo(0, -0.24);
  ctx.lineTo(0.03, -0.12);
  ctx.lineTo(0.03, 0.12);
  ctx.lineTo(0, 0.2);
  ctx.lineTo(-0.03, 0.12);
  ctx.lineTo(-0.03, -0.12);
  ctx.closePath();
  ctx.fill();
  for (const s of [-1, 1]) {
    ctx.beginPath();
    ctx.moveTo(s * 0.03, -0.07);
    ctx.lineTo(s * 0.24, 0.03);
    ctx.lineTo(s * 0.24, 0.075);
    ctx.lineTo(s * 0.03, 0.03);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(s * 0.025, 0.12);
    ctx.lineTo(s * 0.11, 0.15);
    ctx.lineTo(s * 0.11, 0.18);
    ctx.lineTo(s * 0.025, 0.17);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

// ---------------------------------------------------------------------------------------
// Gauge definitions. back/front are static layers rendered once; moving(ctx, v, g) is called
// on each redraw with the values array that `values(model)` returned.
// ---------------------------------------------------------------------------------------

const ASI = {
  eps: 0.08,
  values: (m) => [m.ias],
  back(ctx) {
    drawBezel(ctx);
    arc(ctx, 0.765, asiAngle(48), asiAngle(129), 0.034, '#2db14f');
    arc(ctx, 0.765, asiAngle(129), asiAngle(163), 0.034, '#f0c919');
    arc(ctx, 0.722, asiAngle(40), asiAngle(85), 0.022, WHITE);
    tick(ctx, asiAngle(163), 0.7, 0.788, 0.03, '#e0281c');
    for (let kt = 40; kt <= 160; kt += 5) {
      const major = kt % 10 === 0;
      tick(ctx, asiAngle(kt), major ? 0.6 : 0.65, 0.7, major ? 0.015 : 0.009);
    }
    for (let kt = 40; kt <= 160; kt += 20) {
      const [x, y] = polar(asiAngle(kt), 0.5);
      txt(ctx, String(kt), x, y, 0.105);
    }
    for (let mph = 40; mph <= 180; mph += 10) {
      const major = mph % 20 === 0;
      tick(ctx, asiAngle(mph / MPH_PER_KT), major ? 0.355 : 0.385, 0.43, major ? 0.01 : 0.007, '#cfd5d6');
      if (major) {
        const [x, y] = polar(asiAngle(mph / MPH_PER_KT), 0.3);
        txt(ctx, String(mph), x, y, 0.06, { color: '#cfd5d6' });
      }
    }
    txt(ctx, 'MPH', 0, 0.37, 0.045, { color: '#cfd5d6' });
    txt(ctx, 'AIRSPEED', 0, 0.5, 0.065);
    txt(ctx, 'KNOTS', 0, 0.6, 0.075);
  },
  front: (ctx) => drawGlass(ctx),
  moving(ctx, v) {
    drawNeedle(ctx, asiAngle(v[0]), 0.72, { tail: 0.14, w: 0.03 });
    hub(ctx, 0.07);
  },
};

const AI_PITCH_K = 0.0215; // face units per degree of pitch
const AI_BALL = 0.62;

const AI = {
  eps: 0.06,
  values: (m) => [m.pitch, m.roll],
  back(ctx) {
    drawBezel(ctx);
    // Bank scale on the fixed face, outside the ball window.
    arc(ctx, 0.71, -60 * DEG, 60 * DEG, 0.009, WHITE);
    for (const s of [-1, 1]) {
      for (const [deg, len] of [[10, 0.045], [20, 0.045], [30, 0.075], [45, 0.05], [60, 0.075], [90, 0.09]]) {
        tick(ctx, s * deg * DEG, 0.71 + 0.0, 0.71 + len, deg >= 30 ? 0.014 : 0.01);
      }
    }
    ctx.fillStyle = WHITE;
    ctx.beginPath();
    ctx.moveTo(0, -0.665);
    ctx.lineTo(-0.045, -0.765);
    ctx.lineTo(0.045, -0.765);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#000';
    circ(ctx, 0, 0, AI_BALL + 0.02);
    ctx.fill();
    ctx.strokeStyle = '#2a2b2e';
    ctx.lineWidth = 0.006;
    circ(ctx, 0, 0, AI_BALL + 0.022);
    ctx.stroke();
  },
  build(g) {
    // Sphere shading, blitted over the ball but under the sky pointer.
    g.shade = makeLayer(g.w, g.h, g.base);
    const ctx = g.shade.ctx;
    circ(ctx, 0, 0, AI_BALL);
    ctx.clip();
    const grad = ctx.createRadialGradient(0, -0.05, 0.25, 0, 0, AI_BALL);
    grad.addColorStop(0, 'rgba(0,0,0,0)');
    grad.addColorStop(1, 'rgba(0,0,0,0.55)');
    ctx.fillStyle = grad;
    ctx.fillRect(-1, -1, 2, 2);
  },
  front(ctx) {
    // Miniature aircraft (fixed) in orange.
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.7)';
    ctx.shadowBlur = 0.03 * (ctx.canvas.width / 2);
    ctx.shadowOffsetY = 0.02 * (ctx.canvas.width / 2);
    ctx.strokeStyle = '#ff8f1c';
    ctx.fillStyle = '#ff8f1c';
    ctx.lineCap = 'butt';
    ctx.lineWidth = 0.04;
    for (const s of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(s * 0.54, 0);
      ctx.lineTo(s * 0.23, 0);
      ctx.stroke();
      ctx.lineWidth = 0.034;
      ctx.beginPath();
      ctx.moveTo(s * 0.23, 0);
      ctx.lineTo(s * 0.11, 0.075);
      ctx.stroke();
      ctx.lineWidth = 0.04;
      ctx.fillRect(s > 0 ? 0.52 : -0.56, -0.03, 0.04, 0.07);
    }
    circ(ctx, 0, 0, 0.034);
    ctx.fill();
    ctx.restore();

    knob(ctx, 0, 0.935, 0.05, 0.4);
    drawGlass(ctx);
  },
  moving(ctx, v, g) {
    const [pitch, roll] = v;
    ctx.save();
    circ(ctx, 0, 0, AI_BALL);
    ctx.clip();
    ctx.rotate(-roll * DEG);
    ctx.translate(0, clamp(pitch, -70, 70) * AI_PITCH_K);
    let grad = ctx.createLinearGradient(0, -2.2, 0, 0);
    grad.addColorStop(0, '#1b5aa5');
    grad.addColorStop(1, '#63b0ea');
    ctx.fillStyle = grad;
    ctx.fillRect(-3, -4, 6, 4);
    grad = ctx.createLinearGradient(0, 0, 0, 2.2);
    grad.addColorStop(0, '#a46a33');
    grad.addColorStop(1, '#52301a');
    ctx.fillStyle = grad;
    ctx.fillRect(-3, 0, 6, 4);
    ctx.fillStyle = WHITE;
    ctx.fillRect(-3, -0.006, 6, 0.012);
    ctx.strokeStyle = WHITE;
    ctx.lineWidth = 0.008;
    for (let p = 5; p <= 25; p += 5) {
      const major = p % 10 === 0;
      const hw = major ? 0.17 : 0.085;
      for (const s of [-1, 1]) {
        const y = -s * p * AI_PITCH_K;
        ctx.beginPath();
        ctx.moveTo(-hw, y);
        ctx.lineTo(hw, y);
        ctx.stroke();
        if (major) {
          txt(ctx, String(p), -hw - 0.05, y, 0.06);
          txt(ctx, String(p), hw + 0.05, y, 0.06);
        }
      }
    }
    ctx.restore();
    ctx.drawImage(g.shade.canvas, -1, -1, 2, 2);

    // Sky pointer rides the ball and points at the fixed bank scale.
    ctx.save();
    ctx.rotate(-roll * DEG);
    ctx.shadowColor = 'rgba(0,0,0,0.6)';
    ctx.shadowBlur = 0.02 * (ctx.canvas.width / 2);
    ctx.fillStyle = '#ffa01f';
    ctx.beginPath();
    ctx.moveTo(0, -0.69);
    ctx.lineTo(-0.05, -0.6);
    ctx.lineTo(0.05, -0.6);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  },
};

const ALT_WIN = { x: 0.3, y: -0.058, w: 0.32, h: 0.116 };

function drawKollsman(ctx, setting) {
  const { x, y, w, h } = ALT_WIN;
  const s = setting * 100;
  const whole = Math.floor(s + 1e-9);
  const frac = clamp(s - whole, 0, 1);
  const digits = String(whole).padStart(4, '0').slice(-4).split('').map(Number);
  const adv = 0.056;
  const dotAdv = 0.03;
  const total = adv * 4 + dotAdv;
  const dh = 0.095;
  const cy = y + h / 2;
  ctx.save();
  rrect(ctx, x, y, w, h, 0.012);
  ctx.clip();
  ctx.fillStyle = '#050505';
  ctx.fillRect(x, y, w, h);
  let cx = x + (w - total) / 2;
  for (let i = 0; i < 4; i++) {
    const px = cx + adv / 2;
    if (i < 3) {
      txt(ctx, String(digits[i]), px, cy, 0.092, { weight: '600' });
    } else {
      for (let k = -1; k <= 1; k++) {
        txt(ctx, String((digits[3] + k + 10) % 10), px, cy + (k - frac) * dh, 0.092, { weight: '600' });
      }
    }
    cx += adv;
    if (i === 1) {
      txt(ctx, '.', cx + dotAdv / 2, cy + 0.025, 0.1);
      cx += dotAdv;
    }
  }
  const g = ctx.createLinearGradient(0, y, 0, y + h);
  g.addColorStop(0, 'rgba(0,0,0,0.75)');
  g.addColorStop(0.3, 'rgba(0,0,0,0)');
  g.addColorStop(0.7, 'rgba(0,0,0,0)');
  g.addColorStop(1, 'rgba(0,0,0,0.75)');
  ctx.fillStyle = g;
  ctx.fillRect(x, y, w, h);
  ctx.restore();
}

const ALT = {
  eps: [0.4, 0.0005],
  values: (m) => [m.altInd, m.kollDisp],
  back(ctx) {
    drawBezel(ctx);
    for (let i = 0; i < 50; i++) {
      const a = (i / 50) * TAU;
      const major = i % 5 === 0;
      tick(ctx, a, major ? 0.66 : 0.72, 0.78, major ? 0.014 : 0.008);
    }
    for (let n = 0; n < 10; n++) {
      const [x, y] = polar((n / 10) * TAU, 0.545);
      txt(ctx, String(n), x, y, 0.135);
    }
    txt(ctx, 'ALT', 0, -0.33, 0.07);
    txt(ctx, '100 FEET', 0, -0.255, 0.045, { color: '#cfd5d6' });
    const { x, y, w, h } = ALT_WIN;
    ctx.fillStyle = '#000';
    rrect(ctx, x - 0.015, y - 0.015, w + 0.03, h + 0.03, 0.02);
    ctx.fill();
    ctx.strokeStyle = '#6a6d72';
    ctx.lineWidth = 0.008;
    ctx.stroke();
    txt(ctx, 'IN HG', 0.46, 0.115, 0.04, { color: '#cfd5d6' });
  },
  front: (ctx) => drawGlass(ctx),
  moving(ctx, v) {
    drawKollsman(ctx, v[1]);
    const a = altAngles(v[0]);
    const R = ctx.canvas.width / 2;
    // 10,000 ft: thin pointer with an outer triangle.
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.55)';
    ctx.shadowBlur = 0.03 * R;
    ctx.shadowOffsetX = 0.02 * R;
    ctx.shadowOffsetY = 0.035 * R;
    ctx.rotate(a.tenThousands);
    ctx.fillStyle = WHITE;
    ctx.fillRect(-0.007, -0.64, 0.014, 0.74);
    ctx.beginPath();
    ctx.moveTo(0, -0.645);
    ctx.lineTo(-0.045, -0.775);
    ctx.lineTo(0.045, -0.775);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
    // 1,000 ft: short broad pointer.
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.55)';
    ctx.shadowBlur = 0.03 * R;
    ctx.shadowOffsetX = 0.02 * R;
    ctx.shadowOffsetY = 0.035 * R;
    ctx.rotate(a.thousands);
    ctx.fillStyle = WHITE;
    ctx.beginPath();
    ctx.moveTo(0, -0.44);
    ctx.lineTo(0.058, -0.28);
    ctx.lineTo(0.026, -0.28);
    ctx.lineTo(0.026, 0.1);
    ctx.lineTo(-0.026, 0.1);
    ctx.lineTo(-0.026, -0.28);
    ctx.lineTo(-0.058, -0.28);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
    // 100 ft: long tapered needle with a counterweight.
    drawNeedle(ctx, a.hundreds, 0.72, { tail: 0.2, w: 0.024, tipW: 0.006 });
    ctx.save();
    ctx.rotate(a.hundreds);
    ctx.fillStyle = WHITE;
    ctx.fillRect(-0.04, 0.12, 0.08, 0.08);
    ctx.restore();
    hub(ctx, 0.06);
  },
};

const TC_TUBE = { yc: -0.57, Rt: 1.2, span: 0.36 };
const tubeY = (x) => TC_TUBE.yc + Math.sqrt(TC_TUBE.Rt ** 2 - x * x);

const TC = {
  eps: [0.03, 0.004],
  values: (m) => [m.turnRate, m.slip],
  back(ctx) {
    drawBezel(ctx);
    txt(ctx, 'D.C. ELEC', 0, -0.665, 0.052, { color: '#cfd5d6' });
    txt(ctx, 'TURN COORDINATOR', 0, -0.57, 0.062);
    // Standard-rate (3 deg/s) reference marks at about 20 degrees of symbol bank.
    for (const s of [-1, 1]) {
      ctx.save();
      ctx.translate(s * 0.66 * Math.cos(20 * DEG), s * 0.66 * Math.sin(20 * DEG));
      ctx.rotate(20 * DEG);
      ctx.fillStyle = WHITE;
      ctx.fillRect(-0.05, -0.012, 0.1, 0.024);
      ctx.restore();
      ctx.fillStyle = WHITE;
      ctx.fillRect(s * 0.66 - 0.04, -0.009, 0.08, 0.018);
    }
    txt(ctx, 'L', -0.62, -0.31, 0.09);
    txt(ctx, 'R', 0.62, 0.16, 0.09);
    txt(ctx, '2 MIN', 0, 0.27, 0.06);
    txt(ctx, 'NO PITCH', 0, 0.355, 0.05, { color: '#cfd5d6' });
    txt(ctx, 'INFORMATION', 0, 0.41, 0.05, { color: '#cfd5d6' });

    // Curved inclinometer tube with reference bars.
    const a0 = Math.PI / 2 - Math.asin(TC_TUBE.span / TC_TUBE.Rt);
    const a1 = Math.PI / 2 + Math.asin(TC_TUBE.span / TC_TUBE.Rt);
    const tubeArc = (w, style) => {
      ctx.strokeStyle = style;
      ctx.lineWidth = w;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(0, TC_TUBE.yc, TC_TUBE.Rt, a0, a1);
      ctx.stroke();
    };
    tubeArc(0.15, '#050506');
    tubeArc(0.132, '#5a5d62');
    const g = ctx.createLinearGradient(0, 0.52, 0, 0.68);
    g.addColorStop(0, '#e3e5e7');
    g.addColorStop(1, '#8b8f94');
    tubeArc(0.112, g);
    ctx.strokeStyle = '#0a0a0b';
    ctx.lineWidth = 0.014;
    ctx.lineCap = 'butt';
    for (const s of [-1, 1]) {
      const x = s * 0.066;
      ctx.beginPath();
      ctx.moveTo(x, tubeY(x) - 0.056);
      ctx.lineTo(x, tubeY(x) + 0.056);
      ctx.stroke();
    }
  },
  front: (ctx) => drawGlass(ctx),
  moving(ctx, v) {
    const [rate, slip] = v;
    // Inclinometer ball.
    const bx = clamp(slip, -1, 1) * 0.3;
    const by = tubeY(bx);
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.5)';
    ctx.shadowBlur = 0.015 * (ctx.canvas.width / 2);
    let g = ctx.createRadialGradient(bx - 0.018, by - 0.02, 0, bx, by, 0.054);
    g.addColorStop(0, '#5b5e63');
    g.addColorStop(0.35, '#16171a');
    g.addColorStop(1, '#000');
    ctx.fillStyle = g;
    circ(ctx, bx, by, 0.054);
    ctx.fill();
    ctx.restore();

    // Airplane symbol (rear view) banks 1:1 with turn rate: 3 deg/s sits on the L/R marks.
    ctx.save();
    ctx.translate(0, -0.02);
    ctx.rotate(clamp((rate / 3) * 20, -40, 40) * DEG);
    ctx.shadowColor = 'rgba(0,0,0,0.6)';
    ctx.shadowBlur = 0.025 * (ctx.canvas.width / 2);
    ctx.shadowOffsetY = 0.025 * (ctx.canvas.width / 2);
    ctx.fillStyle = WHITE;
    ctx.beginPath();
    ctx.moveTo(-0.62, 0);
    ctx.lineTo(-0.1, -0.035);
    ctx.lineTo(0.1, -0.035);
    ctx.lineTo(0.62, 0);
    ctx.lineTo(0.1, 0.04);
    ctx.lineTo(-0.1, 0.04);
    ctx.closePath();
    ctx.fill();
    circ(ctx, 0, 0.004, 0.085);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(-0.022, -0.05);
    ctx.lineTo(0.022, -0.05);
    ctx.lineTo(0.013, -0.255);
    ctx.lineTo(-0.013, -0.255);
    ctx.closePath();
    ctx.fill();
    ctx.fillRect(-0.17, -0.275, 0.34, 0.032);
    ctx.restore();
  },
};

function drawBug(ctx, a) {
  ctx.save();
  ctx.rotate(a);
  ctx.fillStyle = '#ff7a00';
  ctx.strokeStyle = 'rgba(0,0,0,0.5)';
  ctx.lineWidth = 0.004;
  for (const s of [-1, 1]) {
    ctx.fillRect(s > 0 ? 0.028 : -0.058, -0.825, 0.03, 0.115);
  }
  ctx.fillRect(-0.058, -0.825, 0.116, 0.028);
  ctx.restore();
}

const HI = {
  eps: [0.06, 0.1],
  values: (m) => [m.hdg, m.bug],
  back(ctx) {
    drawBezel(ctx);
  },
  build(g) {
    g.card = makeLayer(g.w, g.h, g.base);
    drawCard(g.card.ctx);
  },
  front(ctx) {
    // Fixed lubber mark on the bezel lip and the airplane symbol.
    ctx.fillStyle = WHITE;
    ctx.beginPath();
    ctx.moveTo(0, -0.7);
    ctx.lineTo(-0.045, -0.845);
    ctx.lineTo(0.045, -0.845);
    ctx.closePath();
    ctx.fill();
    drawTopAirplane(ctx, 1);
    knob(ctx, 0.6, 0.79, 0.07, 0.8);
    txt(ctx, 'HDG', 0.6, 0.9, 0.04, { color: '#cfd5d6' });
    drawGlass(ctx);
  },
  moving(ctx, v, g) {
    ctx.save();
    ctx.rotate(-v[0] * DEG);
    ctx.drawImage(g.card.canvas, -1, -1, 2, 2);
    drawBug(ctx, v[1] * DEG);
    ctx.restore();
  },
};

const VSI = {
  eps: 2,
  values: (m) => [m.vsi],
  back(ctx) {
    drawBezel(ctx);
    for (const s of [-1, 1]) {
      for (let f = 0; f <= 2000; f += 100) {
        if (f === 0 && s < 0) continue;
        const a = f === 0 ? vsiAngle(0) : vsiAngle(s * f);
        const major = f % 500 === 0;
        if (f === 0) tick(ctx, a, 0.58, 0.78, 0.018);
        else tick(ctx, a, major ? 0.66 : 0.71, 0.78, major ? 0.014 : 0.008);
      }
      for (const [f, label] of [[500, '.5'], [1000, '1'], [1500, '1.5'], [2000, '2']]) {
        const [x, y] = polar(vsiAngle(s * f), 0.53);
        txt(ctx, label, x, y, 0.1);
      }
    }
    txt(ctx, 'UP', -0.33, -0.2, 0.085);
    txt(ctx, 'DOWN', -0.33, 0.2, 0.085);
    ctx.fillStyle = WHITE;
    ctx.beginPath();
    ctx.moveTo(-0.33, -0.31);
    ctx.lineTo(-0.37, -0.27);
    ctx.lineTo(-0.29, -0.27);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(-0.33, 0.31);
    ctx.lineTo(-0.37, 0.27);
    ctx.lineTo(-0.29, 0.27);
    ctx.closePath();
    ctx.fill();
    txt(ctx, 'VERTICAL SPEED', 0.17, -0.12, 0.05);
    txt(ctx, '100 FEET', 0.17, 0.0, 0.045, { color: '#cfd5d6' });
    txt(ctx, 'PER MIN', 0.17, 0.06, 0.045, { color: '#cfd5d6' });
  },
  front: (ctx) => drawGlass(ctx),
  moving(ctx, v) {
    drawNeedle(ctx, vsiAngle(v[0]), 0.7, { tail: 0.12, w: 0.027 });
    hub(ctx, 0.065);
  },
};

const HOUR_WIN = { x: -0.21, y: 0.4, w: 0.42, h: 0.115 };

const TACH = {
  eps: [3, 0.5],
  values: (m) => [m.rpm, Math.floor(m.hours * 10 + 1e-6)],
  back(ctx) {
    drawBezel(ctx);
    arc(ctx, 0.765, tachAngle(2100), tachAngle(2700), 0.034, '#2db14f');
    tick(ctx, tachAngle(2700), 0.7, 0.788, 0.03, '#e0281c');
    for (let i = 0; i <= 35; i++) {
      const a = tachAngle(i * 100);
      const major = i % 5 === 0;
      tick(ctx, a, major ? 0.6 : 0.66, 0.71, major ? 0.015 : 0.009);
      if (major) {
        const [x, y] = polar(a, 0.5);
        txt(ctx, String(i), x, y, 0.12);
      }
    }
    txt(ctx, 'TACHOMETER', 0, -0.3, 0.06);
    txt(ctx, 'RPM', 0, -0.2, 0.08);
    txt(ctx, 'x100', 0, -0.12, 0.05, { color: '#cfd5d6' });
    const { x, y, w, h } = HOUR_WIN;
    ctx.fillStyle = '#000';
    rrect(ctx, x - 0.015, y - 0.015, w + 0.03, h + 0.03, 0.02);
    ctx.fill();
    ctx.strokeStyle = '#6a6d72';
    ctx.lineWidth = 0.008;
    ctx.stroke();
    txt(ctx, 'HOURS', 0, 0.575, 0.045, { color: '#cfd5d6' });
  },
  front: (ctx) => drawGlass(ctx),
  moving(ctx, v) {
    drawNeedle(ctx, tachAngle(v[0]), 0.71, { tail: 0.14, w: 0.03 });
    hub(ctx, 0.07);
    // Hour meter: counts from 1234.5, tenths wheel in reverse video.
    const { x, y, w, h } = HOUR_WIN;
    const tenths = v[1];
    const s = String(tenths).padStart(5, '0').slice(-5);
    const adv = 0.075;
    const x0 = x + (w - adv * 5 - 0.02) / 2;
    for (let i = 0; i < 5; i++) {
      const px = x0 + i * adv + (i === 4 ? 0.02 : 0);
      if (i === 4) {
        ctx.fillStyle = WHITE;
        ctx.fillRect(px, y + 0.01, adv * 0.92, h - 0.02);
        txt(ctx, s[i], px + adv * 0.46, y + h / 2, 0.095, { color: '#050505', weight: '600' });
      } else {
        txt(ctx, s[i], px + adv / 2, y + h / 2, 0.095, { weight: '600' });
      }
    }
    ctx.fillStyle = WHITE;
    ctx.fillRect(x0 + adv * 4 + 0.003, y + h - 0.036, 0.016, 0.016);
  },
};

// ---- Engine instrument cluster ----------------------------------------------------------

const ENGINE_GAUGES = {
  fuelL: {
    key: 0, label: 'FUEL QTY L', unit: 'GAL', min: 0, max: 26,
    major: [[0, 'E'], [13, ''], [26, 'F']], minor: [6.5, 19.5],
    arcs: [[0, 2, '#e0281c']], redLine: null,
  },
  fuelR: {
    key: 1, label: 'FUEL QTY R', unit: 'GAL', min: 0, max: 26,
    major: [[0, 'E'], [13, ''], [26, 'F']], minor: [6.5, 19.5],
    arcs: [[0, 2, '#e0281c']], redLine: null,
  },
  egt: {
    key: 2, label: 'EGT', unit: '°F x100', min: 1200, max: 1700,
    major: [[1200, '12'], [1400, '14'], [1600, '16']], minor: [1300, 1500, 1700],
    arcs: [], redLine: null,
  },
  ff: {
    key: 3, label: 'FUEL FLOW', unit: 'GPH', min: 0, max: 19,
    major: [[0, '0'], [5, '5'], [10, '10'], [15, '15']], minor: [2.5, 7.5, 12.5, 19],
    arcs: [[0, 19, '#2db14f']], redLine: null,
  },
  oilT: {
    key: 4, label: 'OIL TEMP', unit: '°F', min: 75, max: 250,
    major: [[100, '100'], [150, '150'], [200, '200'], [250, '250']], minor: [75, 125, 175, 225],
    arcs: [[100, 245, '#2db14f']], redLine: 245,
  },
  oilP: {
    key: 5, label: 'OIL PRESS', unit: 'PSI', min: 0, max: 120,
    major: [[0, '0'], [20, '20'], [50, '50'], [90, '90'], [115, '115']], minor: [35, 70, 105],
    arcs: [[20, 50, '#f0c919'], [50, 90, '#2db14f'], [90, 115, '#f0c919']], redLine: 115, redLow: 20,
  },
  vac: {
    key: 6, label: 'VAC', unit: 'IN HG', min: 0, max: 10,
    major: [[0, '0'], [5, '5'], [10, '10']], minor: [1, 2, 3, 4, 6, 7, 8, 9],
    arcs: [[4.5, 5.5, '#2db14f']], redLine: null,
  },
  amps: {
    key: 7, label: 'AMPS', unit: 'AMP', min: -60, max: 60,
    major: [[-60, '-60'], [0, '0'], [60, '+60']], minor: [-30, 30],
    arcs: [], redLine: null,
  },
  cht: {
    key: 8, label: 'CHT', unit: '°F', min: 100, max: 500,
    major: [[100, '100'], [300, '300'], [500, '500']], minor: [200, 400],
    arcs: [[200, 460, '#2db14f']], redLine: 460,
  },
};

const ENGINE_CELLS = [
  [0, 0, ['fuelL']], [1, 0, ['fuelR']],
  [0, 1, ['egt', 'ff']], [1, 1, ['oilT', 'oilP']],
  [0, 2, ['vac', 'amps']], [1, 2, ['cht']],
];
const ENGINE_SWEEP = 32 * DEG;

// Pure layout: cell rectangles and the slot (single gauge) geometry within each.
const ENGINE_SLOTS = [];
const ENGINE_CELL_RECTS = [];
for (const [col, row, keys] of ENGINE_CELLS) {
  const cx = col === 0 ? -0.86 : 0.02;
  const cy = [-0.86, -0.27, 0.32][row];
  const cw = 0.84;
  const ch = 0.54;
  ENGINE_CELL_RECTS.push({ x: cx, y: cy, w: cw, h: ch, dual: keys.length > 1 });
  keys.forEach((key, i) => {
    const sw = keys.length > 1 ? cw / 2 : cw;
    const sx = cx + i * sw;
    const L = keys.length > 1 ? 0.19 : 0.28;
    ENGINE_SLOTS.push({
      def: ENGINE_GAUGES[key],
      x: sx, y: cy, w: sw, h: ch,
      px: sx + sw * (keys.length > 1 ? 0.8 : 0.46),
      py: cy + ch * 0.5 + 0.015,
      L,
      single: keys.length === 1,
    });
  });
}

const slotAngle = (def, v) =>
  Math.PI + (clamp((v - def.min) / (def.max - def.min), 0, 1) * 2 - 1) * ENGINE_SWEEP;

const ENGINE = {
  eps: [0.03, 0.03, 1, 0.03, 0.3, 0.3, 0.015, 0.2, 0.5],
  values: (m) => [m.fuelL, m.fuelR, m.egt, m.ff, m.oilT, m.oilP, m.vac, m.amps, m.cht],
  back(ctx) {
    let g = ctx.createLinearGradient(-1, -1, 1, 1);
    g.addColorStop(0, '#2b2c2f');
    g.addColorStop(0.5, '#161719');
    g.addColorStop(1, '#0c0c0d');
    ctx.fillStyle = g;
    ctx.fillRect(-1, -1, 2, 2);
    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
    ctx.lineWidth = 0.012;
    rrect(ctx, -0.985, -0.985, 1.97, 1.97, 0.05);
    ctx.stroke();
    for (const [sx, sy, rot] of [[-1, -1, 0.4], [1, -1, 1.9], [-1, 1, 2.6], [1, 1, 0.9]]) {
      screw(ctx, sx * 0.935, sy * 0.935, 0.034, rot);
    }
    ctx.fillStyle = '#000';
    rrect(ctx, -0.9, -0.9, 1.8, 1.8, 0.04);
    ctx.fill();

    for (const c of ENGINE_CELL_RECTS) {
      g = ctx.createLinearGradient(0, c.y, 0, c.y + c.h);
      g.addColorStop(0, '#17181a');
      g.addColorStop(1, '#0a0b0c');
      ctx.fillStyle = g;
      rrect(ctx, c.x, c.y, c.w, c.h, 0.03);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.09)';
      ctx.lineWidth = 0.008;
      ctx.stroke();
      if (c.dual) {
        ctx.strokeStyle = 'rgba(255,255,255,0.12)';
        ctx.beginPath();
        ctx.moveTo(c.x + c.w / 2, c.y + 0.05);
        ctx.lineTo(c.x + c.w / 2, c.y + c.h - 0.05);
        ctx.stroke();
      }
    }

    for (const s of ENGINE_SLOTS) {
      const d = s.def;
      const rAt = (v, r) => {
        const th = slotAngle(d, v);
        return [s.px + Math.cos(th) * r, s.py + Math.sin(th) * r];
      };
      ctx.lineCap = 'butt';
      ctx.lineWidth = 0.013;
      ctx.strokeStyle = WHITE;
      ctx.beginPath();
      ctx.arc(s.px, s.py, s.L, slotAngle(d, d.min), slotAngle(d, d.max));
      ctx.stroke();
      for (const [a, b, color] of d.arcs) {
        ctx.lineWidth = 0.026;
        ctx.strokeStyle = color;
        ctx.beginPath();
        ctx.arc(s.px, s.py, s.L, slotAngle(d, a), slotAngle(d, b));
        ctx.stroke();
      }
      const line = (v, r0, r1, w, color) => {
        const [x0, y0] = rAt(v, r0);
        const [x1, y1] = rAt(v, r1);
        ctx.strokeStyle = color;
        ctx.lineWidth = w;
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.stroke();
      };
      for (const v of d.minor) line(v, s.L + 0.012, s.L + 0.03, 0.007, WHITE);
      for (const [v, label] of d.major) {
        line(v, s.L + 0.012, s.L + 0.045, 0.011, WHITE);
        if (label) {
          const [x, y] = rAt(v, s.L + 0.082);
          txt(ctx, label, x, y, 0.046);
        }
      }
      if (d.redLine !== null && d.redLine !== undefined) line(d.redLine, s.L - 0.025, s.L + 0.05, 0.018, '#e0281c');
      if (d.redLow !== undefined) line(d.redLow, s.L - 0.025, s.L + 0.05, 0.018, '#e0281c');
      if (s.single) {
        txt(ctx, d.label, s.px + 0.08, s.py - 0.045, 0.052, { align: 'left' });
        txt(ctx, d.unit, s.px + 0.08, s.py + 0.045, 0.044, { align: 'left', color: '#cfd5d6' });
      } else {
        txt(ctx, d.label, s.x + s.w * 0.5, s.y + 0.048, 0.046);
        txt(ctx, d.unit, s.x + s.w * 0.5, s.y + s.h - 0.04, 0.036, { color: '#cfd5d6' });
      }
    }
  },
  front(ctx) {
    // One long glass sheet across the cluster.
    ctx.save();
    ctx.beginPath();
    ctx.rect(-0.9, -0.9, 1.8, 1.8);
    ctx.clip();
    const g = ctx.createLinearGradient(-0.9, -0.9, 0.3, 0.9);
    g.addColorStop(0, 'rgba(255,255,255,0.13)');
    g.addColorStop(0.35, 'rgba(255,255,255,0.03)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(-0.9, -0.9);
    ctx.lineTo(0.5, -0.9);
    ctx.lineTo(-0.35, 0.9);
    ctx.lineTo(-0.9, 0.9);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  },
  moving(ctx, v) {
    const R = ctx.canvas.width / 2;
    for (const s of ENGINE_SLOTS) {
      const th = slotAngle(s.def, v[s.def.key]);
      ctx.save();
      ctx.translate(s.px, s.py);
      ctx.shadowColor = 'rgba(0,0,0,0.6)';
      ctx.shadowBlur = 0.02 * R;
      ctx.shadowOffsetX = 0.012 * R;
      ctx.shadowOffsetY = 0.02 * R;
      ctx.strokeStyle = WHITE;
      ctx.lineCap = 'butt';
      ctx.lineWidth = 0.015;
      ctx.beginPath();
      ctx.moveTo(-Math.cos(th) * 0.035, -Math.sin(th) * 0.035);
      ctx.lineTo(Math.cos(th) * (s.L + 0.005), Math.sin(th) * (s.L + 0.005));
      ctx.stroke();
      ctx.fillStyle = '#1b1c1e';
      circ(ctx, 0, 0, 0.022);
      ctx.fill();
      ctx.restore();
    }
  },
};

// ---- CDI -------------------------------------------------------------------------------

const CDI_DOT = 0.11;

const CDI = {
  eps: [0.1, 0.02, 0.5],
  values: (m) => [m.obs, m.cdiDev, m.cdiFlag],
  back(ctx) {
    drawBezel(ctx);
    // Deviation scale: 2 dots either side of centre, 5 degrees per dot.
    ctx.fillStyle = WHITE;
    for (let i = -2; i <= 2; i++) {
      if (i === 0) continue;
      circ(ctx, i * CDI_DOT, 0, 0.016);
      ctx.fill();
    }
    ctx.strokeStyle = WHITE;
    ctx.lineWidth = 0.008;
    circ(ctx, 0, 0, 0.026);
    ctx.stroke();
    // Glideslope dots.
    for (let i = -2; i <= 2; i++) {
      if (i === 0) continue;
      circ(ctx, -0.36, i * 0.075, 0.011);
      ctx.fill();
    }
    ctx.fillRect(-0.39, -0.004, 0.06, 0.008);
    drawTopAirplane(ctx, 0.9);
    txt(ctx, 'NAV 1', 0.32, -0.28, 0.055, { color: '#cfd5d6' });
    // Course index triangle on the bezel lip.
    ctx.fillStyle = WHITE;
    ctx.beginPath();
    ctx.moveTo(0, -0.7);
    ctx.lineTo(-0.045, -0.845);
    ctx.lineTo(0.045, -0.845);
    ctx.closePath();
    ctx.fill();
  },
  build(g) {
    g.card = makeLayer(g.w, g.h, g.base);
    drawCard(g.card.ctx, { numR: 0.6, numSize: 0.12, letterSize: 0.15 });
  },
  front(ctx) {
    knob(ctx, -0.6, 0.79, 0.07, -0.6);
    txt(ctx, 'OBS', -0.6, 0.9, 0.04, { color: '#cfd5d6' });
    drawGlass(ctx);
  },
  moving(ctx, v, g) {
    const [obs, dev, flag] = v;
    ctx.save();
    ctx.rotate(-obs * DEG);
    ctx.drawImage(g.card.canvas, -1, -1, 2, 2);
    ctx.restore();

    // TO/FROM/OFF window.
    ctx.fillStyle = '#000';
    rrect(ctx, -0.14, 0.27, 0.28, 0.1, 0.012);
    ctx.fill();
    ctx.strokeStyle = '#5a5d62';
    ctx.lineWidth = 0.006;
    ctx.stroke();
    if (flag === 0) {
      ctx.fillStyle = '#c4231a';
      ctx.fillRect(-0.13, 0.28, 0.26, 0.08);
      txt(ctx, 'OFF', 0, 0.32, 0.065, { color: '#fff' });
    } else {
      txt(ctx, flag === 1 ? 'TO' : 'FROM', 0, 0.32, 0.065);
    }

    // Parked glideslope needle and its red flag.
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.6)';
    ctx.shadowBlur = 0.02 * (ctx.canvas.width / 2);
    ctx.shadowOffsetY = 0.02 * (ctx.canvas.width / 2);
    ctx.fillStyle = '#ffb52e';
    ctx.fillRect(-0.3, -0.435, 0.6, 0.014);
    ctx.restore();
    ctx.fillStyle = '#c4231a';
    ctx.fillRect(-0.455, 0.19, 0.075, 0.05);
    txt(ctx, 'GS', -0.4175, 0.215, 0.036, { color: '#fff' });

    // Course deviation needle.
    const x = clamp(dev, -11, 11) / 5 * CDI_DOT;
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.6)';
    ctx.shadowBlur = 0.025 * (ctx.canvas.width / 2);
    ctx.shadowOffsetX = 0.015 * (ctx.canvas.width / 2);
    ctx.shadowOffsetY = 0.025 * (ctx.canvas.width / 2);
    ctx.fillStyle = '#ffb52e';
    ctx.fillRect(x - 0.012, -0.36, 0.024, 0.74);
    ctx.restore();
  },
};

// ---- Clock -----------------------------------------------------------------------------

const CLOCK = {
  eps: 0.2,
  values: (m) => [m.clockSecs],
  back(ctx) {
    drawBezel(ctx);
    for (let i = 0; i < 60; i++) {
      const a = (i / 60) * TAU;
      if (i % 5 === 0) tick(ctx, a, 0.66, 0.77, 0.022);
      else tick(ctx, a, 0.72, 0.77, 0.008);
    }
    for (let h = 1; h <= 12; h++) {
      const [x, y] = polar((h / 12) * TAU, 0.52);
      txt(ctx, String(h), x, y, 0.15);
    }
  },
  front: (ctx) => drawGlass(ctx),
  moving(ctx, v) {
    const secs = v[0];
    const hrA = (secs / 43200) * TAU;
    const minA = (mod(secs, 3600) / 3600) * TAU;
    const secA = (mod(secs, 60) / 60) * TAU;
    const R = ctx.canvas.width / 2;
    const hand = (a, len, w, tail, color) => {
      ctx.save();
      ctx.shadowColor = 'rgba(0,0,0,0.55)';
      ctx.shadowBlur = 0.025 * R;
      ctx.shadowOffsetX = 0.015 * R;
      ctx.shadowOffsetY = 0.03 * R;
      ctx.rotate(a);
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(-w, tail);
      ctx.lineTo(-w * 0.6, -len * 0.7);
      ctx.lineTo(0, -len);
      ctx.lineTo(w * 0.6, -len * 0.7);
      ctx.lineTo(w, tail);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    };
    hand(hrA, 0.4, 0.035, 0.07, WHITE);
    hand(minA, 0.62, 0.026, 0.09, WHITE);
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.5)';
    ctx.shadowBlur = 0.02 * R;
    ctx.shadowOffsetY = 0.03 * R;
    ctx.rotate(secA);
    ctx.fillStyle = '#f26a1b';
    ctx.fillRect(-0.007, -0.7, 0.014, 0.85);
    circ(ctx, 0, 0.12, 0.022);
    ctx.fill();
    ctx.restore();
    hub(ctx, 0.04);
  },
};

// ---- Whiskey compass -------------------------------------------------------------------

const CMP_WIN = { x: -0.84, y: -0.52, w: 1.68, h: 0.6 };
const CMP_PX_PER_DEG = 1.68 / 62;

const COMPASS = {
  eps: 0.12,
  values: (m) => [m.cmp],
  back(ctx) {
    let g = ctx.createLinearGradient(-1, -1, 1, 1);
    g.addColorStop(0, '#26272a');
    g.addColorStop(1, '#0c0c0d');
    ctx.fillStyle = g;
    ctx.fillRect(-1, -1, 2, 2);
    const { x, y, w, h } = CMP_WIN;
    // Bezel around the window.
    g = ctx.createLinearGradient(0, y - 0.1, 0, y + h + 0.1);
    g.addColorStop(0, '#4a4c50');
    g.addColorStop(0.5, '#141517');
    g.addColorStop(1, '#2f3135');
    ctx.fillStyle = g;
    rrect(ctx, x - 0.09, y - 0.09, w + 0.18, h + 0.18, 0.1);
    ctx.fill();
    ctx.fillStyle = '#000';
    rrect(ctx, x - 0.025, y - 0.025, w + 0.05, h + 0.05, 0.05);
    ctx.fill();
    // Deviation card holder.
    ctx.fillStyle = '#0a0a0b';
    rrect(ctx, -0.74, 0.3, 1.48, 0.58, 0.04);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.15)';
    ctx.lineWidth = 0.01;
    ctx.stroke();
    ctx.fillStyle = '#d9d4c1';
    rrect(ctx, -0.68, 0.35, 1.36, 0.48, 0.025);
    ctx.fill();
    const ink = '#1a1a18';
    txt(ctx, 'COMPASS DEVIATION', 0, 0.42, 0.075, { color: ink });
    txt(ctx, 'FOR    N    30    60    E   120  150', 0, 0.55, 0.07, { color: ink, weight: '600' });
    txt(ctx, 'STEER  0    1     2     1     0     -1 ', 0, 0.66, 0.07, { color: ink, weight: '600' });
    txt(ctx, 'FOR    S   210   240   W   300  330', 0, 0.75, 0.07, { color: ink, weight: '600' });
  },
  front(ctx) {
    const { x, y, w, h } = CMP_WIN;
    ctx.save();
    rrect(ctx, x, y, w, h, 0.03);
    ctx.clip();
    // Cylindrical shading toward the window edges.
    let g = ctx.createLinearGradient(x, 0, x + w, 0);
    g.addColorStop(0, 'rgba(0,0,0,0.65)');
    g.addColorStop(0.18, 'rgba(0,0,0,0.1)');
    g.addColorStop(0.5, 'rgba(0,0,0,0)');
    g.addColorStop(0.82, 'rgba(0,0,0,0.1)');
    g.addColorStop(1, 'rgba(0,0,0,0.65)');
    ctx.fillStyle = g;
    ctx.fillRect(x, y, w, h);
    // Lubber line.
    ctx.fillStyle = '#e8e8e4';
    ctx.fillRect(-0.011, y, 0.022, h);
    ctx.strokeStyle = '#000';
    ctx.lineWidth = 0.006;
    ctx.beginPath();
    ctx.moveTo(-0.011, y);
    ctx.lineTo(-0.011, y + h);
    ctx.moveTo(0.011, y);
    ctx.lineTo(0.011, y + h);
    ctx.stroke();
    // Glass glare.
    g = ctx.createLinearGradient(x, y, x + w * 0.5, y + h);
    g.addColorStop(0, 'rgba(255,255,255,0.22)');
    g.addColorStop(0.5, 'rgba(255,255,255,0.05)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + w * 0.62, y);
    ctx.lineTo(x + w * 0.38, y + h);
    ctx.lineTo(x, y + h);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  },
  moving(ctx, v) {
    const { x, y, w, h } = CMP_WIN;
    const hdg = v[0];
    ctx.save();
    rrect(ctx, x, y, w, h, 0.03);
    ctx.clip();
    ctx.fillStyle = '#d9d4c1';
    ctx.fillRect(x, y, w, h);
    const base = Math.round(hdg / 5) * 5;
    const ink = '#1c1c1a';
    for (let d = -40; d <= 40; d += 5) {
      const a = base + d;
      const n = mod(a, 360);
      const px = (a - hdg) * CMP_PX_PER_DEG;
      const major = n % 30 === 0;
      const mid = n % 10 === 0;
      ctx.fillStyle = ink;
      const tl = major ? 0.2 : mid ? 0.14 : 0.09;
      const tw = major ? 0.022 : 0.014;
      ctx.fillRect(px - tw / 2, y, tw, tl);
      ctx.fillRect(px - tw / 2, y + h - tl, tw, tl);
      if (major) {
        const labels = { 0: 'N', 90: 'E', 180: 'S', 270: 'W' };
        const label = labels[n] ?? String(n / 10);
        txt(ctx, label, px, y + h / 2, labels[n] ? 0.28 : 0.22, { color: n === 0 ? '#b3190f' : ink });
      }
    }
    ctx.restore();
  },
};

// ---- Radio stack -----------------------------------------------------------------------
// Drawn in logical 512x1024 pixels; the context transform scales it to the canvas.

const RADIO_W = 512;
const RADIO_H = 1024;
const AMBER = '#ffb347';
const AMBER_DIM = '#2b1a08';
const PX = 8;
const PW = 496;
const PANELS = {
  audio: { y: 12, h: 140 },
  com1: { y: 160, h: 196 },
  com2: { y: 364, h: 150 },
  ap: { y: 522, h: 170 },
  adf: { y: 700, h: 138 },
  xpdr: { y: 846, h: 168 },
};

function ptxt(ctx, s, x, y, size, o = {}) {
  const k = ctx.getTransform().a;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(o.squeeze ?? 0.88, 1);
  ctx.font = `${o.weight || 'bold'} ${size}px ${FONT}`;
  ctx.textAlign = o.align || 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = o.color || '#e6e6e2';
  if (o.glow) {
    ctx.shadowColor = o.glow;
    ctx.shadowBlur = (o.blur ?? 8) * k;
  }
  ctx.fillText(s, 0, 0);
  ctx.restore();
}

const SEVEN = {
  0: 'abcdef', 1: 'bc', 2: 'abdeg', 3: 'abcdg', 4: 'bcfg', 5: 'acdfg',
  6: 'acdefg', 7: 'abc', 8: 'abcdefg', 9: 'abcdfg', '-': 'g', ' ': '',
};

function hbar(ctx, x0, x1, y, t) {
  ctx.moveTo(x0, y);
  ctx.lineTo(x0 + t / 2, y - t / 2);
  ctx.lineTo(x1 - t / 2, y - t / 2);
  ctx.lineTo(x1, y);
  ctx.lineTo(x1 - t / 2, y + t / 2);
  ctx.lineTo(x0 + t / 2, y + t / 2);
  ctx.closePath();
}

function vbar(ctx, x, y0, y1, t) {
  ctx.moveTo(x, y0);
  ctx.lineTo(x + t / 2, y0 + t / 2);
  ctx.lineTo(x + t / 2, y1 - t / 2);
  ctx.lineTo(x, y1);
  ctx.lineTo(x - t / 2, y1 - t / 2);
  ctx.lineTo(x - t / 2, y0 + t / 2);
  ctx.closePath();
}

// Draws a seven-segment string; lit=false paints the unlit "ghost" segments.
function seg7(ctx, str, x, y, W, H, t, lit) {
  const slant = 0.1;
  const p = t * 0.75;
  const gap = t * 1.3;
  const k = ctx.getTransform().a;
  ctx.save();
  ctx.translate(x + slant * H, y);
  ctx.transform(1, 0, -slant, 1, 0, 0);
  ctx.fillStyle = lit ? AMBER : AMBER_DIM;
  if (lit) {
    ctx.shadowColor = '#ff8a00';
    ctx.shadowBlur = 9 * k;
  }
  let cx = 0;
  const h2 = H / 2;
  for (const ch of str) {
    if (ch === '.') {
      ctx.beginPath();
      ctx.rect(cx + t * 0.15, H - t * 1.05, t * 1.05, t * 1.05);
      ctx.fill();
      cx += t * 1.9;
      continue;
    }
    const segs = SEVEN[lit ? ch : '8'] ?? '';
    ctx.beginPath();
    for (const s of segs) {
      if (s === 'a') hbar(ctx, cx + p, cx + W - p, t / 2, t);
      else if (s === 'g') hbar(ctx, cx + p, cx + W - p, h2, t);
      else if (s === 'd') hbar(ctx, cx + p, cx + W - p, H - t / 2, t);
      else if (s === 'f') vbar(ctx, cx + t / 2, p, h2 - t * 0.2, t);
      else if (s === 'b') vbar(ctx, cx + W - t / 2, p, h2 - t * 0.2, t);
      else if (s === 'e') vbar(ctx, cx + t / 2, h2 + t * 0.2, H - p, t);
      else if (s === 'c') vbar(ctx, cx + W - t / 2, h2 + t * 0.2, H - p, t);
    }
    ctx.fill();
    cx += W + gap;
  }
  ctx.restore();
}

function plate(ctx, y, h) {
  ctx.save();
  ctx.fillStyle = 'rgba(0,0,0,0.6)';
  rrect(ctx, PX + 2, y + 3, PW, h, 7);
  ctx.fill();
  const g = ctx.createLinearGradient(0, y, 0, y + h);
  g.addColorStop(0, '#26272a');
  g.addColorStop(0.5, '#161719');
  g.addColorStop(1, '#0f1011');
  ctx.fillStyle = g;
  rrect(ctx, PX, y, PW, h, 7);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.16)';
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(PX + 7, y + 0.8);
  ctx.lineTo(PX + PW - 7, y + 0.8);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(0,0,0,0.8)';
  ctx.lineWidth = 1;
  rrect(ctx, PX + 0.5, y + 0.5, PW - 1, h - 1, 7);
  ctx.stroke();
  ctx.restore();
  screw(ctx, PX + 11, y + 11, 4.2, 0.5);
  screw(ctx, PX + PW - 11, y + 11, 4.2, 1.8);
  screw(ctx, PX + 11, y + h - 11, 4.2, 2.6);
  screw(ctx, PX + PW - 11, y + h - 11, 4.2, 0.9);
}

function displayBox(ctx, x, y, w, h) {
  ctx.fillStyle = '#020202';
  rrect(ctx, x, y, w, h, 4);
  ctx.fill();
  const g = ctx.createLinearGradient(0, y, 0, y + h);
  g.addColorStop(0, 'rgba(255,255,255,0.07)');
  g.addColorStop(0.15, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  rrect(ctx, x, y, w, h, 4);
  ctx.fill();
  ctx.strokeStyle = '#3b3d41';
  ctx.lineWidth = 1.5;
  rrect(ctx, x, y, w, h, 4);
  ctx.stroke();
}

function button(ctx, x, y, w, h, label, o = {}) {
  const { lit = false, size = 11 } = o;
  ctx.save();
  ctx.fillStyle = 'rgba(0,0,0,0.6)';
  rrect(ctx, x + 1, y + 2, w, h, 3);
  ctx.fill();
  const g = ctx.createLinearGradient(0, y, 0, y + h);
  g.addColorStop(0, '#3a3c40');
  g.addColorStop(1, '#1d1e21');
  ctx.fillStyle = g;
  rrect(ctx, x, y, w, h, 3);
  ctx.fill();
  ctx.strokeStyle = '#000';
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.strokeStyle = 'rgba(255,255,255,0.2)';
  ctx.beginPath();
  ctx.moveTo(x + 3, y + 1.2);
  ctx.lineTo(x + w - 3, y + 1.2);
  ctx.stroke();
  ctx.fillStyle = lit ? '#74ff95' : '#14261a';
  ctx.fillRect(x + w * 0.28, y + 4, w * 0.44, 2.5);
  ctx.restore();
  if (label) ptxt(ctx, label, x + w / 2, y + h / 2 + 3, size);
}

function swapButton(ctx, x, y) {
  button(ctx, x, y, 32, 36, '');
  ctx.fillStyle = '#e6e6e2';
  ctx.beginPath();
  ctx.moveTo(x + 5, y + 14);
  ctx.lineTo(x + 13, y + 9);
  ctx.lineTo(x + 13, y + 19);
  ctx.closePath();
  ctx.moveTo(x + 27, y + 24);
  ctx.lineTo(x + 19, y + 19);
  ctx.lineTo(x + 19, y + 29);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = '#e6e6e2';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(x + 13, y + 14);
  ctx.lineTo(x + 27, y + 14);
  ctx.moveTo(x + 5, y + 24);
  ctx.lineTo(x + 19, y + 24);
  ctx.stroke();
}

const COMNAV1 = { cx: 20, nx: 262, w: 180, rowA: PANELS.com1.y + 40, rowS: PANELS.com1.y + 92 };

function drawComNavPanel(ctx, p, o) {
  plate(ctx, p.y, p.h);
  const { dw, W, H, t, rowA, rowS, boxY, boxH, knobY, kr, label } = o;
  for (const [x0, name, big] of [[COMNAV1.cx, `COM ${label}`, true], [COMNAV1.nx, `NAV ${label}`, false]]) {
    ptxt(ctx, name, x0 + 2, p.y + 20, 14, { align: 'left' });
    displayBox(ctx, x0, boxY, dw, boxH);
    const str = big ? '888.888' : '888.88';
    seg7(ctx, str, x0 + 10, rowA, W, H, t, false);
    seg7(ctx, str, x0 + 10, rowS, W, H, t, false);
    ptxt(ctx, 'ACT', x0 + dw - 6, rowA + 8, 9, { align: 'right', color: '#7a4a12' });
    ptxt(ctx, 'STBY', x0 + dw - 6, rowS + 8, 9, { align: 'right', color: '#7a4a12' });
    swapButton(ctx, x0 + dw + 6, boxY + boxH / 2 - 18);
    knob(ctx, x0 + 36, knobY, kr, -0.5);
    knob(ctx, x0 + 118, knobY, kr, 0.7);
    knob(ctx, x0 + 118, knobY, kr * 0.5, 0.7);
    ptxt(ctx, 'VOL', x0 + 36, knobY + kr + 9, 9, { color: '#9fa3a8' });
  }
}

function drawRadioBack(ctx) {
  ctx.fillStyle = '#050506';
  ctx.fillRect(0, 0, RADIO_W, RADIO_H);

  // --- Audio panel ---
  const a = PANELS.audio;
  plate(ctx, a.y, a.h);
  const lamps = [['O', '#3f7dff', 62], ['M', '#ffb02e', 110], ['I', '#f2f2f2', 158]];
  for (const [letter, color, x] of lamps) {
    ctx.fillStyle = '#000';
    circ(ctx, x, a.y + 42, 17);
    ctx.fill();
    const g = ctx.createRadialGradient(x - 4, a.y + 38, 0, x, a.y + 42, 15);
    g.addColorStop(0, color);
    g.addColorStop(1, '#0a0a0a');
    ctx.globalAlpha = 0.22;
    ctx.fillStyle = g;
    circ(ctx, x, a.y + 42, 14);
    ctx.fill();
    ctx.globalAlpha = 1;
    ptxt(ctx, letter, x, a.y + 43, 14, { color: '#9a9ca0' });
  }
  ptxt(ctx, 'MKR', 110, a.y + 72, 9, { color: '#9fa3a8' });
  knob(ctx, 80, a.y + 106, 19, -0.8);
  knob(ctx, 150, a.y + 106, 19, 0.9);
  ptxt(ctx, 'MIC', 80, a.y + 130, 9, { color: '#9fa3a8' });
  ptxt(ctx, 'VOL', 150, a.y + 130, 9, { color: '#9fa3a8' });
  const row1 = ['COM 1', 'COM 2', 'COM 1/2', 'SPKR'];
  const row2 = ['NAV 1', 'NAV 2', 'ADF', 'DME'];
  row1.forEach((l, i) => button(ctx, 214 + i * 70, a.y + 26, 62, 36, l, { lit: i === 0 || i === 3, size: 10 }));
  row2.forEach((l, i) => button(ctx, 214 + i * 70, a.y + 76, 62, 36, l, { lit: i === 0, size: 10 }));

  // --- COM 1 / NAV 1 chrome (digits are dynamic) ---
  drawComNavPanel(ctx, PANELS.com1, {
    dw: 180, W: 20, H: 38, t: 4.6, rowA: COMNAV1.rowA, rowS: COMNAV1.rowS,
    boxY: PANELS.com1.y + 32, boxH: 108, knobY: PANELS.com1.y + 168, kr: 18, label: '1',
  });

  // --- COM 2 / NAV 2, static ---
  const c2 = PANELS.com2;
  const o2 = {
    dw: 180, W: 17, H: 31, t: 3.9, rowA: c2.y + 35, rowS: c2.y + 77,
    boxY: c2.y + 27, boxH: 89, knobY: c2.y + 132, kr: 12, label: '2',
  };
  drawComNavPanel(ctx, c2, o2);
  seg7(ctx, '121.500', COMNAV1.cx + 10, o2.rowA, o2.W, o2.H, o2.t, true);
  seg7(ctx, '118.000', COMNAV1.cx + 10, o2.rowS, o2.W, o2.H, o2.t, true);
  seg7(ctx, '115.90', COMNAV1.nx + 10, o2.rowA, o2.W, o2.H, o2.t, true);
  seg7(ctx, '109.50', COMNAV1.nx + 10, o2.rowS, o2.W, o2.H, o2.t, true);

  // --- Autopilot faceplate ---
  const ap = PANELS.ap;
  plate(ctx, ap.y, ap.h);
  ctx.fillStyle = '#020303';
  rrect(ctx, 28, ap.y + 16, 456, 44, 4);
  ctx.fill();
  ctx.strokeStyle = '#3b3d41';
  ctx.lineWidth = 1.5;
  ctx.stroke();
  const apLabels = ['AP', 'HDG', 'NAV', 'APR', 'REV', 'ALT', 'UP', 'DN'];
  apLabels.forEach((l, i) => button(ctx, 28 + i * 57, ap.y + 78, 49, 38, l, { size: 11 }));
  knob(ctx, 72, ap.y + 144, 15, -0.4);
  knob(ctx, 440, ap.y + 144, 15, 0.6);

  // --- ADF ---
  const adf = PANELS.adf;
  plate(ctx, adf.y, adf.h);
  ptxt(ctx, 'ADF', 28, adf.y + 20, 14, { align: 'left' });
  displayBox(ctx, 24, adf.y + 34, 200, 64);
  seg7(ctx, '8888', 38, adf.y + 46, 27, 40, 5.2, false);
  seg7(ctx, '0350', 38, adf.y + 46, 27, 40, 5.2, true);
  ptxt(ctx, 'kHz', 212, adf.y + 86, 10, { align: 'right', color: '#7a4a12' });
  ['ANT', 'ADF', 'BFO'].forEach((l, i) => button(ctx, 244 + i * 78, adf.y + 34, 70, 32, l, { lit: i === 1, size: 11 }));
  ['FRQ', 'FLT/ET', 'SET/RST'].forEach((l, i) => button(ctx, 244 + i * 78, adf.y + 76, 70, 32, l, { size: 10 }));
  knob(ctx, 50, adf.y + 118, 14, 0.3);
  knob(ctx, 120, adf.y + 118, 14, -0.7);

  // --- Transponder chrome ---
  const x = PANELS.xpdr;
  plate(ctx, x.y, x.h);
  ptxt(ctx, 'XPDR', 28, x.y + 20, 14, { align: 'left' });
  displayBox(ctx, 24, x.y + 32, 266, 70);
  seg7(ctx, '8888', 38, x.y + 41, 32, 52, 6.2, false);
  ptxt(ctx, 'R', 310, x.y + 86, 10, { color: '#9fa3a8' });
  ctx.fillStyle = '#000';
  circ(ctx, 310, x.y + 58, 14);
  ctx.fill();
  ctx.fillStyle = '#2f1b07';
  circ(ctx, 310, x.y + 58, 11);
  ctx.fill();
  button(ctx, 338, x.y + 32, 64, 34, 'IDENT', { size: 11 });
  button(ctx, 410, x.y + 32, 64, 34, 'VFR', { size: 11 });
  for (let i = 0; i < 8; i++) button(ctx, 28 + i * 48, x.y + 116, 40, 34, String(i), { size: 14 });
  knob(ctx, 452, x.y + 128, 20, 0);
  for (const [label, deg] of [['OFF', -80], ['SBY', -28], ['ON', 28], ['ALT', 80]]) {
    const ang = deg * DEG;
    ptxt(ctx, label, 452 + Math.sin(ang) * 34, x.y + 128 - Math.cos(ang) * 34 + 3, 8, { color: '#9fa3a8' });
  }
}

const XPDR_MODES = ['STBY', 'ALT', 'ON', 'OFF', 'TEST'];
const XPDR_KNOB = { 3: -80, 0: -28, 2: 28, 1: 80, 4: 28 };
const modeIndex = (mode) => {
  const i = XPDR_MODES.indexOf(String(mode ?? 'STBY').toUpperCase());
  return i < 0 ? 0 : i;
};

const RADIO = {
  eps: [0.0001, 0.0001, 0.0001, 0.0001, 0.5, 0.5, 0.5, 0.5],
  values: (m) => [m.c1a, m.c1s, m.n1a, m.n1s, m.xCode, m.xMode, m.xBlink, m.radioOn],
  back: drawRadioBack,
  moving(ctx, v) {
    const [c1a, c1s, n1a, n1s, code, mode, blink, radioOn] = v;
    if (radioOn) {
      seg7(ctx, c1a.toFixed(3), COMNAV1.cx + 10, COMNAV1.rowA, 20, 38, 4.6, true);
      seg7(ctx, c1s.toFixed(3), COMNAV1.cx + 10, COMNAV1.rowS, 20, 38, 4.6, true);
      seg7(ctx, n1a.toFixed(2), COMNAV1.nx + 10, COMNAV1.rowA, 20, 38, 4.6, true);
      seg7(ctx, n1s.toFixed(2), COMNAV1.nx + 10, COMNAV1.rowS, 20, 38, 4.6, true);
    } else {
      // Radio off: blank displays (the faceplate's unlit segments and labels are covered).
      const box = PANELS.com1;
      displayBox(ctx, COMNAV1.cx, box.y + 32, COMNAV1.w, 108);
      displayBox(ctx, COMNAV1.nx, box.y + 32, COMNAV1.w, 108);
    }

    const x = PANELS.xpdr;
    seg7(ctx, String(Math.round(code)).padStart(4, '0').slice(-4), 38, x.y + 41, 32, 52, 6.2, true);
    const txtMode = XPDR_MODES[mode] === 'OFF' ? '' : XPDR_MODES[mode];
    ptxt(ctx, txtMode, 252, x.y + 67, 21, { color: AMBER, glow: '#ff8a00', blur: 9 });
    if (blink && mode === 1) {
      ctx.save();
      ctx.shadowColor = '#ffa030';
      ctx.shadowBlur = 14 * ctx.getTransform().a;
      ctx.fillStyle = '#ffc060';
      circ(ctx, 310, x.y + 58, 10);
      ctx.fill();
      ctx.restore();
    }
    ctx.save();
    ctx.translate(452, x.y + 128);
    ctx.rotate((XPDR_KNOB[mode] ?? -28) * DEG);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2.6;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(0, -4);
    ctx.lineTo(0, -12);
    ctx.stroke();
    ctx.restore();
  },
};

// ---------------------------------------------------------------------------------------
// Instruments
// ---------------------------------------------------------------------------------------

function makeLayer(w, h, base) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(...base);
  return { canvas, ctx };
}

function makeTexture(canvas) {
  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  return t;
}

const lp = (cur, target, k) => cur + (target - cur) * k;

function clockSeconds() {
  const d = new Date();
  return mod(d.getHours(), 12) * 3600 + d.getMinutes() * 60 + d.getSeconds() + d.getMilliseconds() / 1000;
}

export class Instruments {
  constructor({ size = 512 } = {}) {
    this.size = size;
    this.time = 0;
    this._snap = true;
    this.m = {
      ias: 0, pitch: 0, roll: 0, altInd: FIELD_ELEVATION_FT, kollDisp: WEATHER.qnhInHg, kollSet: WEATHER.qnhInHg,
      turnRate: 0, slip: 0, hdg: 0, bug: 0, vsi: 0, rpm: 0, hours: 1234.5,
      fuelL: 0, fuelR: 0, egt: 1200, ff: 0, oilT: 75, oilP: 0, vac: 0, amps: 0, cht: 100,
      obs: 0, cdiDev: 0, cdiFlag: 0, clockSecs: clockSeconds(),
      cmp: 0, cmpOmega: 0,
      c1a: 118.7, c1s: 121.8, n1a: 113.1, n1s: 115.9, xCode: 1200, xMode: 0, xBlink: 0, radioOn: 0,
    };

    const S = size;
    const defs = {
      asi: [ASI, S, S], ai: [AI, S, S], alt: [ALT, S, S], tc: [TC, S, S], hi: [HI, S, S],
      vsi: [VSI, S, S], tach: [TACH, S, S], engine: [ENGINE, S, S], cdi: [CDI, S, S],
      clock: [CLOCK, S, S], compass: [COMPASS, 256, 256],
      radio: [RADIO, S, S * 2],
    };

    this.textures = {};
    this.canvases = {};
    this.gauges = [];
    for (const [name, [def, w, h]] of Object.entries(defs)) {
      const radio = name === 'radio';
      const base = radio ? [w / RADIO_W, 0, 0, w / RADIO_W, 0, 0] : [w / 2, 0, 0, h / 2, w / 2, h / 2];
      const rect = radio ? [0, 0, RADIO_W, RADIO_H] : [-1, -1, 2, 2];
      const main = makeLayer(w, h, base);
      const g = { name, def, w, h, base, rect, canvas: main.canvas, ctx: main.ctx, last: null, lastTime: -1 };
      g.back = makeLayer(w, h, base);
      g.front = makeLayer(w, h, base);
      def.back(g.back.ctx, g);
      def.build?.(g);
      def.front?.(g.front.ctx, g);
      g.texture = makeTexture(g.canvas);
      this.textures[name] = g.texture;
      this.canvases[name] = g.canvas;
      this.gauges.push(g);
    }
    for (const g of this.gauges) this._redraw(g, g.def.values(this.m));
  }

  _redraw(g, v) {
    const ctx = g.ctx;
    ctx.setTransform(...g.base);
    ctx.drawImage(g.back.canvas, ...g.rect);
    g.def.moving(ctx, v, g);
    ctx.drawImage(g.front.canvas, ...g.rect);
    g.last = v;
    g.lastTime = this.time;
    g.texture.needsUpdate = true;
  }

  update(state, avionics, dt) {
    const step = clamp(num(dt, 1 / 60), 0, 0.1);
    this.time += step;
    const m = this.m;
    const o = state?.out ?? {};
    const eng = state?.engine ?? {};
    const fuel = state?.fuel ?? {};
    const av = avionics ?? {};
    const snap = this._snap;
    const k = (tau) => (snap ? 1 : 1 - Math.exp(-step / tau));

    const kollSet = num(av.kollsmanInHg, WEATHER.qnhInHg);
    m.kollSet = kollSet;
    m.kollDisp = lp(m.kollDisp, kollSet, k(0.12));
    const altTarget = num(o.altitudeFt) + (kollSet - WEATHER.qnhInHg) * 1000;
    m.altInd = lp(m.altInd, altTarget, k(0.08));
    m.ias = lp(m.ias, num(o.iasKt), k(0.2));
    m.pitch = lp(m.pitch, num(o.pitchDeg), k(0.1));
    m.roll = lp(m.roll, num(o.rollDeg), k(0.1));
    m.turnRate = lp(m.turnRate, num(o.turnRateDps), k(0.2));
    m.slip = lp(m.slip, num(o.slip), k(0.15));
    m.vsi = lp(m.vsi, num(o.verticalSpeedFpm), k(1.5));
    const hdgTarget = num(o.headingMagDeg);
    m.hdg = mod(m.hdg + wrap180(hdgTarget - m.hdg) * k(0.15), 360);
    m.bug = num(av.headingBug, m.bug);
    m.rpm = lp(m.rpm, num(eng.rpm), k(0.25));
    if (eng.running && step > 0) m.hours += (step / 3600) * (num(eng.rpm) / 2400);

    m.fuelL = lp(m.fuelL, num(fuel.leftGal), k(0.4));
    m.fuelR = lp(m.fuelR, num(fuel.rightGal), k(0.4));
    m.egt = lp(m.egt, num(eng.egtF, 1200), k(0.5));
    m.ff = lp(m.ff, num(eng.fuelFlowGph), k(0.4));
    m.oilT = lp(m.oilT, num(eng.oilTempF, 75), k(0.5));
    m.oilP = lp(m.oilP, num(eng.oilPressPsi), k(0.35));
    m.vac = lp(m.vac, num(o.vacuumInHg), k(0.4));
    m.amps = lp(m.amps, num(o.ammeterA), k(0.3));
    m.cht = lp(m.cht, num(eng.cht, 100), k(0.5));

    // Whiskey compass: second-order spring toward heading, plus northerly-turning-error lag.
    const hdgRad = hdgTarget * DEG;
    const bias = clamp(-num(o.rollDeg) * 0.8 * Math.cos(hdgRad), -40, 40);
    const target = hdgTarget + bias;
    if (snap) {
      m.cmp = mod(target, 360);
      m.cmpOmega = 0;
    } else {
      const wn = 2;
      const zeta = 0.3;
      const n = Math.max(1, Math.ceil(step / 0.01));
      const h = step / n;
      for (let i = 0; i < n; i++) {
        const diff = wrap180(target - m.cmp);
        m.cmpOmega += (wn * wn * diff - 2 * zeta * wn * m.cmpOmega) * h;
        m.cmp += m.cmpOmega * h;
      }
      m.cmp = mod(m.cmp, 360);
    }

    // VOR CDI for NAV1.
    m.obs = mod(num(av.obsDeg, m.obs), 360);
    const nav1 = av.nav1 ?? {};
    if (state?.position && Math.abs(num(nav1.active) - VOR_LGA_FREQ) < 0.01) {
      const r = vorRadialAndDeviation(state.position.x, state.position.z, m.obs);
      m.cdiDev = lp(m.cdiDev, r.deviationDeg, k(0.15));
      m.cdiFlag = r.toFrom === 'TO' ? 1 : 2;
    } else {
      m.cdiDev = lp(m.cdiDev, 0, k(0.15));
      m.cdiFlag = 0;
    }

    m.clockSecs = clockSeconds();

    // Radio stack.
    const c1 = av.com1 ?? {};
    const xp = av.xpdr ?? {};
    m.c1a = num(Number(c1.active), m.c1a);
    m.c1s = num(Number(c1.standby), m.c1s);
    m.n1a = num(Number(nav1.active), m.n1a);
    m.n1s = num(Number(nav1.standby), m.n1s);
    m.xCode = num(Number(xp.code), m.xCode);
    m.xMode = modeIndex(xp.mode);
    m.xBlink = m.xMode === 1 && mod(this.time, 3) < 0.4 ? 1 : 0;
    m.radioOn = av.radioOn ? 1 : 0;

    this._snap = false;

    const minGap = 1 / MAX_REDRAW_HZ - 1e-4;
    for (const g of this.gauges) {
      if (g.last && this.time - g.lastTime < minGap) continue;
      const v = g.def.values(m);
      if (g.last && !changed(v, g.last, g.def.eps)) continue;
      this._redraw(g, v);
    }
  }

  dispose() {
    for (const t of Object.values(this.textures)) t.dispose();
  }
}

function changed(v, last, eps) {
  for (let i = 0; i < v.length; i++) {
    const e = Array.isArray(eps) ? eps[i] : eps;
    if (Math.abs(v[i] - last[i]) > e) return true;
  }
  return false;
}
