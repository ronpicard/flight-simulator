// Procedural canvas textures for the 3D cockpit (plastic, fabric, carpet, leather,
// non-slip, glass glint, environment, propeller disc). Only used by cockpit.js.
import * as THREE from 'three';

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function toTexture(c, { srgb = true, repeat = true } = {}) {
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  return t;
}

const clamp255 = (v) => Math.max(0, Math.min(255, v));

function noiseCanvas(size, mean, amp, seed, res = 0) {
  const r = rng(seed);
  const n = res || size;
  const c = makeCanvas(n, n);
  const g = c.getContext('2d');
  const img = g.createImageData(n, n);
  for (let i = 0; i < n * n; i++) {
    const v = clamp255(mean + (r() - 0.5) * 2 * amp);
    img.data[i * 4] = v;
    img.data[i * 4 + 1] = v;
    img.data[i * 4 + 2] = v;
    img.data[i * 4 + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  if (!res) return c;
  const out = makeCanvas(size, size);
  const og = out.getContext('2d');
  og.imageSmoothingEnabled = true;
  og.drawImage(c, 0, 0, size, size);
  return out;
}

/** Pebbled grain (crinkle padding, leather): shaded dots with wrap-around so it tiles. */
function grainCanvas(size, count, rMin, rMax, seed, mean = 150) {
  const r = rng(seed);
  const c = makeCanvas(size, size);
  const g = c.getContext('2d');
  g.fillStyle = `rgb(${mean},${mean},${mean})`;
  g.fillRect(0, 0, size, size);
  for (let i = 0; i < count; i++) {
    const x = r() * size;
    const y = r() * size;
    const rad = rMin + r() * (rMax - rMin);
    const light = 150 + r() * 80;
    for (const dx of [-size, 0, size]) {
      for (const dy of [-size, 0, size]) {
        const px = x + dx;
        const py = y + dy;
        if (px < -rad || py < -rad || px > size + rad || py > size + rad) continue;
        const gr = g.createRadialGradient(px - rad * 0.3, py - rad * 0.3, 0, px, py, rad);
        gr.addColorStop(0, `rgba(${light},${light},${light},0.95)`);
        gr.addColorStop(0.7, `rgba(${mean},${mean},${mean},0.8)`);
        gr.addColorStop(1, 'rgba(40,40,40,0.9)');
        g.fillStyle = gr;
        g.beginPath();
        g.arc(px, py, rad, 0, Math.PI * 2);
        g.fill();
      }
    }
  }
  return c;
}

function plasticCanvas() {
  const c = noiseCanvas(256, 205, 20, 11);
  const g = c.getContext('2d');
  g.globalAlpha = 0.4;
  g.drawImage(noiseCanvas(256, 205, 28, 12, 48), 0, 0);
  g.globalAlpha = 1;
  return c;
}

function fabricCanvas(seed) {
  const size = 256;
  const c = noiseCanvas(size, 222, 12, seed);
  const g = c.getContext('2d');
  for (let y = 0; y < size; y += 4) {
    for (let x = 0; x < size; x += 4) {
      const horiz = ((x + y) / 4) % 2 === 0;
      g.fillStyle = 'rgba(0,0,0,0.11)';
      if (horiz) g.fillRect(x, y + 3, 4, 1);
      else g.fillRect(x + 3, y, 1, 4);
      g.fillStyle = 'rgba(255,255,255,0.09)';
      if (horiz) g.fillRect(x, y, 4, 1);
      else g.fillRect(x, y, 1, 4);
    }
  }
  return c;
}

function carpetCanvas() {
  const c = noiseCanvas(256, 200, 38, 21);
  const g = c.getContext('2d');
  g.globalAlpha = 0.5;
  g.drawImage(noiseCanvas(256, 200, 36, 22, 96), 0, 0);
  g.globalAlpha = 1;
  return c;
}

function nonslipCanvas() {
  const size = 128;
  const c = makeCanvas(size, size);
  const g = c.getContext('2d');
  g.fillStyle = 'rgb(150,152,156)';
  g.fillRect(0, 0, size, size);
  const step = 16;
  for (let y = 0; y < size; y += step) {
    for (let x = 0; x < size; x += step) {
      const odd = ((x + y) / step) % 2 === 0;
      g.save();
      g.translate(x + step / 2, y + step / 2);
      g.rotate(odd ? Math.PI / 4 : -Math.PI / 4);
      g.fillStyle = 'rgb(225,227,230)';
      g.strokeStyle = 'rgb(90,92,96)';
      g.lineWidth = 1.2;
      g.beginPath();
      g.ellipse(0, 0, step * 0.42, step * 0.14, 0, 0, Math.PI * 2);
      g.fill();
      g.stroke();
      g.restore();
    }
  }
  return c;
}

function glintCanvas() {
  const size = 128;
  const c = makeCanvas(size, size);
  const g = c.getContext('2d');
  g.fillStyle = 'rgba(255,255,255,0.10)';
  g.fillRect(0, 0, size, size);
  const gr = g.createLinearGradient(0, size * 0.1, size * 0.9, size * 0.8);
  gr.addColorStop(0.0, 'rgba(255,255,255,0)');
  gr.addColorStop(0.28, 'rgba(255,255,255,0)');
  gr.addColorStop(0.4, 'rgba(255,255,255,0.42)');
  gr.addColorStop(0.5, 'rgba(255,255,255,0.05)');
  gr.addColorStop(0.58, 'rgba(255,255,255,0.28)');
  gr.addColorStop(0.7, 'rgba(255,255,255,0)');
  gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr;
  g.fillRect(0, 0, size, size);
  return c;
}

function envCanvas() {
  const w = 512;
  const h = 256;
  const c = makeCanvas(w, h);
  const g = c.getContext('2d');
  const sky = g.createLinearGradient(0, 0, 0, h);
  sky.addColorStop(0, 'rgb(120,170,235)');
  sky.addColorStop(0.45, 'rgb(225,236,248)');
  sky.addColorStop(0.5, 'rgb(250,250,250)');
  sky.addColorStop(0.52, 'rgb(120,130,110)');
  sky.addColorStop(1, 'rgb(45,50,42)');
  g.fillStyle = sky;
  g.fillRect(0, 0, w, h);
  // sun and a couple of bright window-like patches for crisp glints
  const sun = g.createRadialGradient(380, 60, 0, 380, 60, 38);
  sun.addColorStop(0, 'rgba(255,255,240,1)');
  sun.addColorStop(1, 'rgba(255,255,240,0)');
  g.fillStyle = sun;
  g.fillRect(300, 0, 160, 140);
  g.fillStyle = 'rgba(255,255,255,0.95)';
  g.fillRect(96, 78, 70, 36);
  g.fillRect(190, 86, 40, 28);
  return c;
}

function propDiscCanvas() {
  const size = 512;
  const c = makeCanvas(size, size);
  const g = c.getContext('2d');
  const cx = size / 2;
  const R = size / 2 - 2;
  g.clearRect(0, 0, size, size);
  // blurred sweep: dark grey, thinner toward the tips
  const rad = g.createRadialGradient(cx, cx, R * 0.1, cx, cx, R);
  rad.addColorStop(0, 'rgba(25,25,28,0.7)');
  rad.addColorStop(0.35, 'rgba(25,25,28,0.55)');
  rad.addColorStop(0.8, 'rgba(25,25,28,0.4)');
  rad.addColorStop(0.97, 'rgba(25,25,28,0.18)');
  rad.addColorStop(1, 'rgba(25,25,28,0)');
  g.fillStyle = rad;
  g.beginPath();
  g.arc(cx, cx, R, 0, Math.PI * 2);
  g.fill();
  // tip arcs (red tip with a white band inside), two blades 180 degrees apart
  for (let b = 0; b < 2; b++) {
    const a0 = b * Math.PI + 0.1;
    const a1 = a0 + 0.9;
    g.lineCap = 'butt';
    g.lineWidth = R * 0.09;
    g.strokeStyle = 'rgba(190,25,30,0.55)';
    g.beginPath();
    g.arc(cx, cx, R * 0.93, a0, a1);
    g.stroke();
    g.lineWidth = R * 0.05;
    g.strokeStyle = 'rgba(245,245,245,0.5)';
    g.beginPath();
    g.arc(cx, cx, R * 0.83, a0 + 0.05, a1 - 0.05);
    g.stroke();
  }
  return c;
}

export function createTextures() {
  const plastic = toTexture(plasticCanvas());
  const crinkleCanvas = grainCanvas(256, 1400, 2.4, 4.2, 31, 140);
  const leatherCanvas = grainCanvas(256, 2600, 1.6, 2.8, 41, 150);
  const bump = (c) => {
    const t = toTexture(c, { srgb: false });
    return t;
  };
  const env = toTexture(envCanvas(), { repeat: false });
  env.mapping = THREE.EquirectangularReflectionMapping;
  return {
    plastic,
    plasticBump: bump(plasticCanvas()),
    crinkle: toTexture(crinkleCanvas),
    crinkleBump: bump(crinkleCanvas),
    leather: toTexture(leatherCanvas),
    leatherBump: bump(leatherCanvas),
    fabricTan: toTexture(fabricCanvas(51)),
    fabricGrey: toTexture(fabricCanvas(52)),
    carpet: toTexture(carpetCanvas()),
    nonslip: toTexture(nonslipCanvas()),
    glint: toTexture(glintCanvas(), { repeat: false }),
    env,
    propDisc: toTexture(propDiscCanvas(), { repeat: false }),
  };
}
