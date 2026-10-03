// City buildings: OSM extrusions (Manhattan skyline etc.) plus procedural low-rise filler for the boroughs.
//
//   createBuildings(buildingsJson, terrain, { quality, obstacles })       -> { object, update(camera), stats }
//   createBuildingsAsync(buildingsJson, terrain, { quality, onProgress, obstacles }) -> Promise of the same
//
// World frame: +X east, +Y up, -Z north, 1 unit = 1 m (see docs/architecture.md).
// `terrain` supplies isLand(x, z), isPark(x, z), isAirport(x, z) and isWater(x, z).
//
// Facades share one material. A procedural atlas holds eight facade styles; the fragment shader tiles the
// selected style with fract() and samples it with explicit gradients so tile seams never show up in the mip chain.
import * as THREE from 'three';

const CHUNK = 2000; // spatial tile size for culling
const BAY = 3; // metres per window bay
const FLOOR = 4; // metres per floor
const ATLAS_COLS = 4;
const ATLAS_ROWS = 2;
const TILE_M_W = BAY * 4; // one atlas tile covers 4 bays ...
const TILE_M_H = FLOOR * 6; // ... by 6 floors
const MANHATTAN = { x: -9300, z: 3000 };
const OCC_EXTENT = 16000; // occupancy grid covers +-16 km
const OCC_CELL = 20;
const FILLER_MAX_DIST = 12000;

const STYLE = { CURTAIN: 0, DARK: 1, LIMESTONE: 2, BRICK: 3, CONCRETE: 4, WHITE: 5, DECO: 6, MULLION: 7 };

// ---------------------------------------------------------------------------------------------
// Small utilities
// ---------------------------------------------------------------------------------------------

function mulberry32(a) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashInt(x, z, salt = 0) {
  let h =
    Math.imul(Math.round(x * 2) | 0, 374761393) ^
    Math.imul(Math.round(z * 2) | 0, 668265263) ^
    Math.imul((salt | 0) + 1, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return (h ^ (h >>> 16)) >>> 0;
}

const hash01 = (x, z, salt) => hashInt(x, z, salt) / 4294967296;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const smoothstep = (a, b, v) => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
/** sRGB byte triple to linear floats */
const lin = (r, g, b) => [(r / 255) ** 2.2, (g / 255) ** 2.2, (b / 255) ** 2.2];

function makeCanvas(w, h) {
  if (typeof document !== 'undefined') {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }
  return new OffscreenCanvas(w, h);
}

// ---------------------------------------------------------------------------------------------
// Facade atlas (colour canvas + roughness/metalness mask canvas)
// ---------------------------------------------------------------------------------------------

const c8 = (v) => Math.max(0, Math.min(255, Math.round(v)));
const rgb = (c, f = 1) => `rgb(${c8(c[0] * f)},${c8(c[1] * f)},${c8(c[2] * f)})`;
const maskRgb = (rough, metal) => `rgb(0,${c8(rough * 255)},${c8(metal * 255)})`;

function fillBoth(P, x, y, w, h, color, rough, metal) {
  P.c.fillStyle = color;
  P.c.fillRect(x, y, w, h);
  P.m.fillStyle = maskRgb(rough, metal);
  P.m.fillRect(x, y, w, h);
}

function fillGrad(P, x, y, w, h, top, bottom, rough, metal) {
  const g = P.c.createLinearGradient(0, y, 0, y + h);
  g.addColorStop(0, top);
  g.addColorStop(1, bottom);
  P.c.fillStyle = g;
  P.c.fillRect(x, y, w, h);
  P.m.fillStyle = maskRgb(rough, metal);
  P.m.fillRect(x, y, w, h);
}

function speckle(P, count, amp) {
  for (let i = 0; i < count; i++) {
    const v = P.rng() < 0.5 ? 0 : 255;
    P.c.fillStyle = `rgba(${v},${v},${v},${(P.rng() * amp).toFixed(3)})`;
    P.c.fillRect(P.rng() * P.w, P.rng() * P.h, P.k * (1 + P.rng() * 2), P.k * (1 + P.rng() * 2));
  }
}

function eachCell(P, fn) {
  for (let f = 0; f < 6; f++) for (let b = 0; b < 4; b++) fn(b * P.cw, f * P.ch, P.cw, P.ch);
}

const STYLE_PAINTERS = [
  // 0: blue-green curtain glass, ribbon glazing with dark spandrels
  (P) => {
    const k = P.k;
    fillBoth(P, 0, 0, P.w, P.h, rgb([36, 76, 84]), 0.4, 0.6);
    eachCell(P, (x, y, w, h) => {
      const v = 0.86 + P.rng() * 0.28;
      const lit = P.rng() < 0.07;
      const top = lit ? rgb([214, 198, 140], v) : rgb([128, 196, 200], v);
      const bot = lit ? rgb([170, 150, 100], v) : rgb([62, 136, 148], v);
      fillGrad(P, x, y, w, h * 0.72, top, bot, 0.1, 0.6);
      fillBoth(P, x - 2 * k, y, 4 * k, h * 0.72, rgb([28, 44, 50]), 0.4, 0.6);
      fillBoth(P, x, y, w, 3 * k, rgb([28, 44, 50]), 0.4, 0.6);
    });
  },
  // 1: dark glass with bronze mullions
  (P) => {
    const k = P.k;
    fillBoth(P, 0, 0, P.w, P.h, rgb([52, 52, 58]), 0.5, 0.4);
    eachCell(P, (x, y, w, h) => {
      const v = 0.8 + P.rng() * 0.45;
      fillGrad(P, x, y, w, h * 0.8, rgb([100, 128, 154], v), rgb([62, 86, 108], v), 0.1, 0.4);
      fillBoth(P, x - 2.5 * k, y, 5 * k, h, rgb([76, 66, 58]), 0.35, 0.6);
      fillBoth(P, x, y + h * 0.8, w, 2 * k, rgb([76, 66, 58]), 0.35, 0.6);
    });
  },
  // 2: light limestone with punched windows
  (P) => {
    const k = P.k;
    fillBoth(P, 0, 0, P.w, P.h, rgb([208, 199, 176]), 0.93, 0);
    speckle(P, Math.round(2600 * k * k * 4), 0.1);
    for (let i = 0; i < 24; i++) {
      P.c.fillStyle = 'rgba(120,108,88,0.16)';
      P.c.fillRect(0, (i * P.h) / 24, P.w, k);
    }
    eachCell(P, (x, y, w, h) => {
      const wx = x + w * 0.27,
        ww = w * 0.46,
        wy = y + h * 0.2,
        wh = h * 0.6;
      fillBoth(P, wx - 3 * k, wy - 3 * k, ww + 6 * k, wh + 6 * k, rgb([96, 86, 70]), 0.9, 0);
      const v = 0.8 + P.rng() * 0.4;
      fillGrad(P, wx, wy, ww, wh, rgb([64, 84, 102], v), rgb([30, 40, 52], v), 0.1, 0.6);
      fillBoth(P, wx + ww / 2 - 1.5 * k, wy, 3 * k, wh, rgb([214, 208, 192]), 0.8, 0);
      fillBoth(P, wx, wy + wh * 0.38, ww, 3 * k, rgb([214, 208, 192]), 0.8, 0);
      fillBoth(P, wx - 5 * k, wy + wh + 3 * k, ww + 10 * k, 4 * k, rgb([230, 224, 206]), 0.9, 0);
      fillBoth(P, wx - 3 * k, wy - 8 * k, ww + 6 * k, 5 * k, rgb([172, 162, 142]), 0.9, 0);
    });
  },
  // 3: pre-war brown brick with punched double-hung windows
  (P) => {
    const k = P.k;
    fillBoth(P, 0, 0, P.w, P.h, rgb([152, 140, 126]), 0.97, 0);
    const across = 48,
      courses = 192;
    const bw = P.w / across,
      bh = P.h / courses;
    const pal = [
      [158, 82, 60],
      [140, 70, 52],
      [172, 96, 68],
      [130, 74, 58],
      [150, 88, 66],
    ];
    for (let r = 0; r < courses; r++) {
      const off = (r % 2) * bw * 0.5;
      for (let i = -1; i < across; i++) {
        const col = pal[Math.floor(P.rng() * pal.length)];
        P.c.fillStyle = rgb(col, 0.9 + P.rng() * 0.2);
        P.c.fillRect(i * bw + off + 0.4 * k, r * bh + 0.3 * k, bw - 0.9 * k, bh - 0.7 * k);
      }
    }
    eachCell(P, (x, y, w, h) => {
      const wx = x + w * 0.3,
        ww = w * 0.4,
        wy = y + h * 0.18,
        wh = h * 0.62;
      fillBoth(P, wx - 3 * k, wy - 3 * k, ww + 6 * k, wh + 6 * k, rgb([226, 220, 206]), 0.7, 0);
      const blind = P.rng() < 0.22;
      const v = 0.8 + P.rng() * 0.4;
      fillGrad(
        P,
        wx,
        wy,
        ww,
        wh,
        blind ? rgb([206, 194, 160]) : rgb([54, 68, 82], v),
        blind ? rgb([176, 164, 132]) : rgb([24, 32, 42], v),
        blind ? 0.9 : 0.1,
        blind ? 0 : 0.5,
      );
      fillBoth(P, wx, wy + wh * 0.48, ww, 3 * k, rgb([226, 220, 206]), 0.7, 0);
      fillBoth(P, wx - 6 * k, wy + wh + 3 * k, ww + 12 * k, 5 * k, rgb([200, 192, 176]), 0.9, 0);
      fillBoth(P, wx - 4 * k, wy - 8 * k, ww + 8 * k, 5 * k, rgb([196, 188, 170]), 0.9, 0);
    });
  },
  // 4: grey concrete office with ribbon windows
  (P) => {
    const k = P.k;
    fillBoth(P, 0, 0, P.w, P.h, rgb([150, 151, 150]), 0.92, 0);
    speckle(P, Math.round(3200 * k * k * 4), 0.12);
    eachCell(P, (x, y, w, h) => {
      const v = 0.82 + P.rng() * 0.36;
      fillGrad(P, x, y + h * 0.2, w, h * 0.56, rgb([118, 148, 166], v), rgb([70, 96, 112], v), 0.14, 0.55);
      fillBoth(P, x, y + h * 0.2, w, 4 * k, rgb([60, 66, 70]), 0.8, 0.1);
      fillBoth(P, x - 4 * k, y + h * 0.2, 8 * k, h * 0.56, rgb([160, 160, 158]), 0.92, 0);
    });
  },
  // 5: white modern with big glazed panels
  (P) => {
    const k = P.k;
    fillBoth(P, 0, 0, P.w, P.h, rgb([236, 236, 232]), 0.6, 0);
    eachCell(P, (x, y, w, h) => {
      const shade = P.rng() < 0.12;
      const v = 0.88 + P.rng() * 0.2;
      fillBoth(P, x + w * 0.1 - 3 * k, y + h * 0.1 - 3 * k, w * 0.8 + 6 * k, h * 0.78 + 6 * k, rgb([250, 250, 248]), 0.5, 0);
      fillGrad(
        P,
        x + w * 0.1,
        y + h * 0.1,
        w * 0.8,
        h * 0.78,
        shade ? rgb([226, 220, 204]) : rgb([170, 198, 214], v),
        shade ? rgb([206, 200, 184]) : rgb([208, 224, 234], v),
        shade ? 0.8 : 0.08,
        shade ? 0 : 0.5,
      );
    });
  },
  // 6: art-deco tan stone with piers and spandrel panels
  (P) => {
    const k = P.k;
    fillBoth(P, 0, 0, P.w, P.h, rgb([198, 172, 120]), 0.92, 0);
    speckle(P, Math.round(1400 * k * k * 4), 0.08);
    eachCell(P, (x, y, w, h) => {
      fillBoth(P, x, y, w * 0.28, h, rgb([216, 192, 140]), 0.9, 0);
      fillBoth(P, x + w * 0.1, y, 2 * k, h, rgb([150, 126, 84]), 0.9, 0);
      fillBoth(P, x + w * 0.19, y, 2 * k, h, rgb([150, 126, 84]), 0.9, 0);
      const wx = x + w * 0.36,
        ww = w * 0.56,
        wy = y + h * 0.08,
        wh = h * 0.58;
      fillBoth(P, wx - 3 * k, wy - 3 * k, ww + 6 * k, wh + 6 * k, rgb([112, 94, 62]), 0.9, 0);
      const v = 0.8 + P.rng() * 0.4;
      fillGrad(P, wx, wy, ww, wh, rgb([54, 64, 74], v), rgb([28, 34, 42], v), 0.12, 0.5);
      fillBoth(P, wx + ww / 2 - 1.5 * k, wy, 3 * k, wh, rgb([190, 166, 118]), 0.85, 0);
      fillBoth(P, x + w * 0.34, y + h * 0.7, w * 0.6, h * 0.26, rgb([168, 142, 92]), 0.9, 0);
      P.c.strokeStyle = rgb([224, 202, 154]);
      P.c.lineWidth = 2 * k;
      P.c.strokeRect(x + w * 0.38, y + h * 0.74, w * 0.52, h * 0.18);
    });
    for (let f = 0; f < 6; f++) fillBoth(P, 0, f * P.ch - k, P.w, 2 * k, rgb([150, 128, 84]), 0.9, 0);
  },
  // 7: glass with a pronounced mullion grid
  (P) => {
    const k = P.k;
    fillBoth(P, 0, 0, P.w, P.h, rgb([84, 108, 122]), 0.4, 0.6);
    eachCell(P, (x, y, w, h) => {
      const bright = P.rng() < 0.1;
      const v = 0.86 + P.rng() * 0.26;
      fillGrad(
        P,
        x,
        y,
        w,
        h * 0.8,
        bright ? rgb([210, 228, 240]) : rgb([146, 176, 192], v),
        bright ? rgb([176, 202, 218]) : rgb([98, 130, 148], v),
        0.08,
        0.55,
      );
      fillBoth(P, x - 2.5 * k, y, 5 * k, h, rgb([190, 196, 200]), 0.3, 0.6);
      fillBoth(P, x + w / 2 - 2.5 * k, y, 5 * k, h * 0.8, rgb([190, 196, 200]), 0.3, 0.6);
      fillBoth(P, x, y - 3 * k, w, 6 * k, rgb([176, 182, 186]), 0.3, 0.6);
      fillBoth(P, x, y + h * 0.8 - 3 * k, w, 6 * k, rgb([176, 182, 186]), 0.3, 0.6);
    });
  },
];

function createFacadeAtlas(size) {
  const tw = size / ATLAS_COLS;
  const th = size / ATLAS_ROWS;
  const colorCanvas = makeCanvas(size, size);
  const maskCanvas = makeCanvas(size, size);
  const c = colorCanvas.getContext('2d');
  const m = maskCanvas.getContext('2d');
  m.fillStyle = maskRgb(0.9, 0);
  m.fillRect(0, 0, size, size);
  const rng = mulberry32(0x5eed1234);
  for (let i = 0; i < STYLE_PAINTERS.length; i++) {
    const col = i % ATLAS_COLS;
    const row = Math.floor(i / ATLAS_COLS);
    for (const g of [c, m]) {
      g.save();
      g.translate(col * tw, row * th);
      g.beginPath();
      g.rect(0, 0, tw, th);
      g.clip();
    }
    STYLE_PAINTERS[i]({ c, m, w: tw, h: th, k: tw / 512, cw: tw / 4, ch: th / 6, rng });
    c.restore();
    m.restore();
  }
  const color = new THREE.CanvasTexture(colorCanvas);
  color.colorSpace = THREE.SRGBColorSpace;
  const mask = new THREE.CanvasTexture(maskCanvas);
  mask.colorSpace = THREE.NoColorSpace;
  for (const t of [color, mask]) {
    t.flipY = false;
    t.anisotropy = 8;
    t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.generateMipmaps = true;
  }
  return { color, mask, tilePx: new THREE.Vector2(tw, th), maxLod: Math.log2(tw) - 2 };
}

// ---------------------------------------------------------------------------------------------
// Material: one MeshStandardMaterial for OSM chunks and instanced filler
// ---------------------------------------------------------------------------------------------

function createFacadeMaterial(atlas) {
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0 });
  const uniforms = {
    uAtlas: { value: atlas.color },
    uMask: { value: atlas.mask },
    uTilePx: { value: atlas.tilePx },
    uMaxLod: { value: atlas.maxLod },
  };
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
attribute vec2 aUv;      // facade coordinates in metres (u along the wall, v up)
attribute float aTile;   // atlas style 0..7, or -1 for flat colour; per instance on the filler
attribute float aFace;   // filler box face: 0 = z face, 1 = x face, 2 = roof
varying vec2 vFUv;
varying float vTile;`,
      )
      .replace(
        '#include <color_vertex>',
        `#include <color_vertex>
#ifdef USE_INSTANCING
  if (aFace > 1.5) {
    // Roof type per building, hashed from its position: tar, gravel, silver coating, green/brown.
    float fiH = fract(sin(dot(instanceMatrix[3].xz, vec2(12.9898, 78.233))) * 43758.5453);
    vec3 fiRoof = fiH < 0.35 ? vec3(0.034, 0.031, 0.027) : fiH < 0.70 ? vec3(0.082, 0.075, 0.064) : fiH < 0.90 ? vec3(0.16, 0.155, 0.145) : vec3(0.055, 0.066, 0.040);
    vColor.rgb = fiRoof * (0.8 + 0.4 * vColor.rgb);
  }
#endif`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
vTile = aTile;
#ifdef USE_INSTANCING
  vec3 fiSc = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
  float fiLen = aFace > 0.5 ? fiSc.z : fiSc.x;
  float fiNb = max(1.0, floor(fiLen / ${BAY.toFixed(1)} + 0.5));
  float fiNf = max(1.0, floor(fiSc.y / ${FLOOR.toFixed(1)} + 0.5));
  vFUv = vec2(aUv.x * fiNb * ${BAY.toFixed(1)}, aUv.y * fiNf * ${FLOOR.toFixed(1)});
  if (aFace > 1.5) vTile = -1.0;
#else
  vFUv = aUv;
#endif`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform sampler2D uAtlas;
uniform sampler2D uMask;
uniform vec2 uTilePx;
uniform float uMaxLod;
varying vec2 vFUv;
varying float vTile;`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
float fRough = -1.0;
float fMetal = -1.0;
vec2 fTuv = vFUv / vec2(${TILE_M_W.toFixed(1)}, ${TILE_M_H.toFixed(1)});
vec2 fGx = dFdx(fTuv);
vec2 fGy = dFdy(fTuv);
if (vTile > -0.5) {
  float ti = floor(vTile + 0.5);
  vec2 tc = vec2(mod(ti, ${ATLAS_COLS.toFixed(1)}), floor(ti / ${ATLAS_COLS.toFixed(1)}));
  vec2 fp = vec2(fract(fTuv.x), 1.0 - fract(fTuv.y));
  float foot = max(length(fGx * uTilePx), length(fGy * uTilePx));
  float lod = clamp(log2(max(foot, 1.0)), 0.0, uMaxLod);
  float lodScale = max(foot / exp2(uMaxLod), 1.0);
  vec2 inset = 0.5 * exp2(lod) / uTilePx;
  fp = clamp(fp, inset, 1.0 - inset);
  vec2 atlasDiv = vec2(${ATLAS_COLS.toFixed(1)}, ${ATLAS_ROWS.toFixed(1)});
  vec2 auv = (tc + fp) / atlasDiv;
  vec2 gx = fGx * vec2(1.0, -1.0) / (lodScale * atlasDiv);
  vec2 gy = fGy * vec2(1.0, -1.0) / (lodScale * atlasDiv);
  diffuseColor.rgb *= textureGrad(uAtlas, auv, gx, gy).rgb;
  vec4 fm = textureGrad(uMask, auv, gx, gy);
  fRough = fm.g;
  fMetal = fm.b;
}`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
if (fRough >= 0.0) roughnessFactor = fRough;`,
      )
      .replace(
        '#include <metalnessmap_fragment>',
        `#include <metalnessmap_fragment>
if (fMetal >= 0.0) metalnessFactor = fMetal;`,
      );
  };
  mat.customProgramCacheKey = () => 'nyc-facade-v1';
  return mat;
}

// ---------------------------------------------------------------------------------------------
// Growable geometry builder
// ---------------------------------------------------------------------------------------------

class GeoBuilder {
  constructor(cap = 4096) {
    this.n = 0;
    this.ni = 0;
    this.cap = cap;
    this.capI = cap * 2;
    this.pos = new Float32Array(cap * 3);
    this.nor = new Float32Array(cap * 3);
    this.col = new Uint8Array(cap * 3);
    this.uv = new Float32Array(cap * 2);
    this.tile = new Int8Array(cap);
    this.idx = new Uint32Array(this.capI);
  }

  grow(extraV) {
    if (this.n + extraV > this.cap) {
      let cap = this.cap;
      while (this.n + extraV > cap) cap *= 2;
      const re = (arr, per) => {
        const a = new arr.constructor(cap * per);
        a.set(arr.subarray(0, this.n * per));
        return a;
      };
      this.pos = re(this.pos, 3);
      this.nor = re(this.nor, 3);
      this.col = re(this.col, 3);
      this.uv = re(this.uv, 2);
      this.tile = re(this.tile, 1);
      this.cap = cap;
    }
  }

  v(x, y, z, nx, ny, nz, r, g, b, u, v, tile) {
    if (this.n >= this.cap) this.grow(1);
    const i = this.n++;
    this.pos[i * 3] = x;
    this.pos[i * 3 + 1] = y;
    this.pos[i * 3 + 2] = z;
    this.nor[i * 3] = nx;
    this.nor[i * 3 + 1] = ny;
    this.nor[i * 3 + 2] = nz;
    this.col[i * 3] = c8(r * 255);
    this.col[i * 3 + 1] = c8(g * 255);
    this.col[i * 3 + 2] = c8(b * 255);
    this.uv[i * 2] = u;
    this.uv[i * 2 + 1] = v;
    this.tile[i] = tile;
    return i;
  }

  tri(a, b, c) {
    if (this.ni + 3 > this.capI) {
      this.capI *= 2;
      const a2 = new Uint32Array(this.capI);
      a2.set(this.idx.subarray(0, this.ni));
      this.idx = a2;
    }
    this.idx[this.ni++] = a;
    this.idx[this.ni++] = b;
    this.idx[this.ni++] = c;
  }

  build() {
    const n = this.n;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos.slice(0, n * 3), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(this.nor.slice(0, n * 3), 3));
    g.setAttribute('color', new THREE.BufferAttribute(this.col.slice(0, n * 3), 3, true));
    g.setAttribute('aUv', new THREE.BufferAttribute(this.uv.slice(0, n * 2), 2));
    g.setAttribute('aTile', new THREE.BufferAttribute(this.tile.slice(0, n), 1));
    const idx = n < 65536 ? Uint16Array.from(this.idx.subarray(0, this.ni)) : this.idx.slice(0, this.ni);
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    g.computeBoundingSphere();
    g.computeBoundingBox();
    // CPU copies are not needed after the GPU upload.
    const drop = function () {
      this.array = null;
    };
    for (const a of Object.values(g.attributes)) a.onUpload(drop);
    g.index.onUpload(drop);
    return g;
  }
}

// ---------------------------------------------------------------------------------------------
// Footprint helpers
// ---------------------------------------------------------------------------------------------

function pointInRing(xs, zs, px, pz) {
  let inside = false;
  for (let i = 0, j = xs.length - 1; i < xs.length; j = i++) {
    if (zs[i] > pz !== zs[j] > pz && px < ((xs[j] - xs[i]) * (pz - zs[i])) / (zs[j] - zs[i]) + xs[i]) inside = !inside;
  }
  return inside;
}

/** Parse [h, minH, x0, z0, ...] into an open ring with screen-CCW winding (negative signed area in x/z). */
function readRing(rec) {
  const xs = [];
  const zs = [];
  for (let k = 2; k + 1 < rec.length; k += 2) {
    const x = rec[k];
    const z = rec[k + 1];
    if (!Number.isFinite(x) || !Number.isFinite(z)) return null;
    const n = xs.length;
    if (n && Math.abs(x - xs[n - 1]) < 0.05 && Math.abs(z - zs[n - 1]) < 0.05) continue;
    xs.push(x);
    zs.push(z);
  }
  while (xs.length > 1 && Math.abs(xs[0] - xs[xs.length - 1]) < 0.05 && Math.abs(zs[0] - zs[zs.length - 1]) < 0.05) {
    xs.pop();
    zs.pop();
  }
  const n = xs.length;
  if (n < 3) return null;
  let a2 = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    a2 += xs[i] * zs[j] - xs[j] * zs[i];
  }
  const area = Math.abs(a2) / 2;
  if (area < 3) return null;
  if (a2 > 0) {
    xs.reverse();
    zs.reverse();
  }
  let minx = Infinity,
    maxx = -Infinity,
    minz = Infinity,
    maxz = -Infinity,
    longest = 0,
    ang = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    minx = Math.min(minx, xs[i]);
    maxx = Math.max(maxx, xs[i]);
    minz = Math.min(minz, zs[i]);
    maxz = Math.max(maxz, zs[i]);
    const l = Math.hypot(xs[j] - xs[i], zs[j] - zs[i]);
    if (l > longest) {
      longest = l;
      ang = Math.atan2(zs[j] - zs[i], xs[j] - xs[i]);
    }
  }
  return { xs, zs, area, minx, maxx, minz, maxz, cx: (minx + maxx) / 2, cz: (minz + maxz) / 2, ang };
}

/** Offset a screen-CCW ring along its outward normal (d > 0 grows, d < 0 shrinks). Returns null if degenerate. */
function offsetRing(xs, zs, d) {
  const n = xs.length;
  const ox = new Array(n);
  const oz = new Array(n);
  for (let i = 0; i < n; i++) {
    const p = (i - 1 + n) % n;
    const q = (i + 1) % n;
    let e1x = xs[i] - xs[p],
      e1z = zs[i] - zs[p];
    let l = Math.hypot(e1x, e1z) || 1;
    e1x /= l;
    e1z /= l;
    let e2x = xs[q] - xs[i],
      e2z = zs[q] - zs[i];
    l = Math.hypot(e2x, e2z) || 1;
    e2x /= l;
    e2z /= l;
    const n1x = -e1z,
      n1z = e1x,
      n2x = -e2z,
      n2z = e2x;
    let mx = n1x + n2x,
      mz = n1z + n2z;
    const ml = Math.hypot(mx, mz);
    if (ml < 1e-4) {
      mx = n1x;
      mz = n1z;
    } else {
      mx /= ml;
      mz /= ml;
    }
    const s = d / Math.max(0.4, mx * n1x + mz * n1z);
    ox[i] = xs[i] + mx * s;
    oz[i] = zs[i] + mz * s;
  }
  let a0 = 0,
    a1 = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    a0 += xs[i] * zs[j] - xs[j] * zs[i];
    a1 += ox[i] * oz[j] - ox[j] * oz[i];
  }
  if (a1 >= 0 || Math.abs(a1) < Math.abs(a0) * 0.3 || Math.abs(a1) > Math.abs(a0) * 3) return null;
  if (d < 0) for (let i = 0; i < n; i++) if (!pointInRing(xs, zs, ox[i], oz[i])) return null;
  return { xs: ox, zs: oz };
}

// ---------------------------------------------------------------------------------------------
// Mesh emitters
// ---------------------------------------------------------------------------------------------

/** Vertical walls around a screen-CCW ring (reverse the ring to face inward). tile < 0 = flat colour. */
function addWalls(B, xs, zs, y0, y1, tile, c, shBot, shTop) {
  const n = xs.length;
  const floors = Math.max(1, Math.round((y1 - y0) / FLOOR));
  const vTop = tile >= 0 ? floors * FLOOR : 0;
  const rb = c[0] * shBot,
    gb = c[1] * shBot,
    bb = c[2] * shBot;
  const rt = c[0] * shTop,
    gt = c[1] * shTop,
    bt = c[2] * shTop;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const dx = xs[j] - xs[i],
      dz = zs[j] - zs[i];
    const len = Math.hypot(dx, dz);
    if (len < 0.05) continue;
    const nx = -dz / len,
      nz = dx / len;
    let u1 = tile >= 0 ? len : 0;
    if (tile >= 0) {
      const bays = Math.max(1, Math.round(len / BAY));
      const k = (bays * BAY) / len;
      if (k > 0.7 && k < 1.45) u1 = bays * BAY;
    }
    const a = B.v(xs[i], y0, zs[i], nx, 0, nz, rb, gb, bb, 0, 0, tile);
    const b = B.v(xs[j], y0, zs[j], nx, 0, nz, rb, gb, bb, u1, 0, tile);
    const c2 = B.v(xs[j], y1, zs[j], nx, 0, nz, rt, gt, bt, u1, vTop, tile);
    const d = B.v(xs[i], y1, zs[i], nx, 0, nz, rt, gt, bt, 0, vTop, tile);
    B.tri(a, b, c2);
    B.tri(a, c2, d);
  }
}

/** Upward-facing flat cap (optionally with holes) triangulated with ShapeUtils. */
function addCap(B, xs, zs, holes, y, c) {
  const px = xs.slice();
  const pz = zs.slice();
  const contour = xs.map((x, i) => new THREE.Vector2(x, zs[i]));
  const hv = holes.map((h) => {
    for (let i = 0; i < h.xs.length; i++) {
      px.push(h.xs[i]);
      pz.push(h.zs[i]);
    }
    return h.xs.map((x, i) => new THREE.Vector2(x, h.zs[i]));
  });
  const tris = THREE.ShapeUtils.triangulateShape(contour, hv);
  const base = B.n;
  for (let i = 0; i < px.length; i++) B.v(px[i], y, pz[i], 0, 1, 0, c[0], c[1], c[2], 0, 0, -1);
  for (const t of tris) {
    const [a, b, d] = t;
    const cross = (pz[b] - pz[a]) * (px[d] - px[a]) - (px[b] - px[a]) * (pz[d] - pz[a]);
    if (cross >= 0) B.tri(base + a, base + b, base + d);
    else B.tri(base + a, base + d, base + b);
  }
}

function rectRing(cx, cz, w, d, ang) {
  const ca = Math.cos(ang),
    sa = Math.sin(ang);
  const pts = [
    [-w / 2, -d / 2],
    [-w / 2, d / 2],
    [w / 2, d / 2],
    [w / 2, -d / 2],
  ];
  return {
    xs: pts.map(([u, v]) => cx + u * ca - v * sa),
    zs: pts.map(([u, v]) => cz + u * sa + v * ca),
  };
}

function addBox(B, cx, cz, w, d, ang, y0, y1, c) {
  const r = rectRing(cx, cz, w, d, ang);
  addWalls(B, r.xs, r.zs, y0, y1, -1, c, 0.9, 1);
  addCap(B, r.xs, r.zs, [], y1, c);
}

function regularRing(cx, cz, radius, sides) {
  const xs = [];
  const zs = [];
  for (let i = 0; i < sides; i++) {
    const a = (i / sides) * Math.PI * 2;
    xs.push(cx + Math.cos(a) * radius);
    zs.push(cz - Math.sin(a) * radius); // increasing angle = screen-CCW
  }
  return { xs, zs };
}

function addCone(B, xs, zs, y, apexY, c) {
  const n = xs.length;
  let cx = 0,
    cz = 0;
  for (let i = 0; i < n; i++) {
    cx += xs[i];
    cz += zs[i];
  }
  cx /= n;
  cz /= n;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const ux = xs[j] - xs[i],
      uz = zs[j] - zs[i];
    const vx = cx - xs[i],
      vy = apexY - y,
      vz = cz - zs[i];
    // normal = u x v  (u has no y component)
    let nx = -uz * vy,
      ny = uz * vx - ux * vz,
      nz = ux * vy;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l;
    ny /= l;
    nz /= l;
    const mx = (xs[i] + xs[j]) / 2 - cx,
      mz = (zs[i] + zs[j]) / 2 - cz;
    const flip = nx * mx + nz * mz < 0;
    if (flip) {
      nx = -nx;
      ny = -ny;
      nz = -nz;
    }
    const a = B.v(xs[i], y, zs[i], nx, ny, nz, c[0], c[1], c[2], 0, 0, -1);
    const b = B.v(xs[j], y, zs[j], nx, ny, nz, c[0], c[1], c[2], 0, 0, -1);
    const t = B.v(cx, apexY, cz, nx, ny, nz, c[0], c[1], c[2], 0, 0, -1);
    if (flip) B.tri(a, t, b);
    else B.tri(a, b, t);
  }
}

function addWaterTower(B, x, z, y, c) {
  const wood = lin(96, 74, 56);
  addBox(B, x, z, 2.4, 2.4, 0, y, y + 1.6, lin(60, 56, 52));
  const ring = regularRing(x, z, 1.7, 8);
  addWalls(B, ring.xs, ring.zs, y + 1.6, y + 4.6, -1, wood, 0.85, 1);
  addCap(B, ring.xs, ring.zs, [], y + 4.6, wood);
  const roof = regularRing(x, z, 1.8, 8);
  addCone(B, roof.xs, roof.zs, y + 4.6, y + 5.9, c);
}

function addParapet(B, xs, zs, y, c) {
  const inner = offsetRing(xs, zs, -0.7);
  addWalls(B, xs, zs, y, y + 1.2, -1, c, 1, 1);
  if (!inner) return;
  addCap(B, xs, zs, [inner], y + 1.2, c);
  addWalls(B, inner.xs.slice().reverse(), inner.zs.slice().reverse(), y, y + 1.2, -1, c, 0.8, 1);
}

// ---------------------------------------------------------------------------------------------
// OSM buildings
// ---------------------------------------------------------------------------------------------

// Style weights for low-rise and tall buildings: curtain, dark, limestone, brick, concrete, white, deco, mullion
const W_LOW = [0.04, 0.02, 0.22, 0.34, 0.12, 0.06, 0.12, 0.08];
const W_HIGH = [0.22, 0.15, 0.08, 0.02, 0.15, 0.08, 0.12, 0.18];

function pickStyle(cx, cz, h) {
  const g = smoothstep(35, 160, h);
  const r = hash01(cx, cz, 3);
  let acc = 0;
  for (let i = 0; i < 8; i++) {
    acc += W_LOW[i] + (W_HIGH[i] - W_LOW[i]) * g;
    if (r < acc) return i;
  }
  return STYLE.CONCRETE;
}

const ROOF_COLOURS = [
  lin(52, 52, 56),
  lin(92, 90, 86),
  lin(120, 104, 84),
  lin(150, 150, 148),
  lin(72, 70, 66),
  lin(64, 84, 64),
];

function pickRoof(rng) {
  const r = rng();
  if (r < 0.4) return ROOF_COLOURS[0];
  if (r < 0.62) return ROOF_COLOURS[1];
  if (r < 0.74) return ROOF_COLOURS[2];
  if (r < 0.86) return ROOF_COLOURS[3];
  if (r < 0.96) return ROOF_COLOURS[4];
  return ROOF_COLOURS[5];
}

function addRoofEquipment(B, ring, roofY, h, style, rng, xs, zs) {
  const area = ring.area;
  const mechMax = area > 1500 ? 3 : area > 400 ? 2 : area > 100 ? 1 : 0;
  const count = mechMax ? Math.floor(rng() * (mechMax + 1)) + (area > 600 ? 1 : 0) : 0;
  const bw = ring.maxx - ring.minx,
    bd = ring.maxz - ring.minz;
  const place = (w, d) => {
    for (let t = 0; t < 8; t++) {
      const px = ring.minx + rng() * bw,
        pz = ring.minz + rng() * bd;
      const ca = Math.cos(ring.ang),
        sa = Math.sin(ring.ang);
      let ok = pointInRing(xs, zs, px, pz);
      for (let s = 0; ok && s < 4; s++) {
        const u = (s & 1 ? 1 : -1) * (w / 2 + 0.8);
        const v = (s & 2 ? 1 : -1) * (d / 2 + 0.8);
        ok = pointInRing(xs, zs, px + u * ca - v * sa, pz + u * sa + v * ca);
      }
      if (ok) return [px, pz];
    }
    return null;
  };
  for (let i = 0; i < count; i++) {
    const w = 2.5 + rng() * 5.5,
      d = 2.5 + rng() * 5.5,
      hh = 2 + rng() * 3.5;
    const p = place(w, d);
    if (!p) continue;
    const grey = 0.14 + rng() * 0.2;
    addBox(B, p[0], p[1], w, d, ring.ang, roofY, roofY + hh, [grey, grey, grey * 1.02]);
  }
  if (style === STYLE.BRICK && h < 80 && h > 14 && area > 150 && rng() < 0.3) {
    const p = place(3.6, 3.6);
    if (p) addWaterTower(B, p[0], p[1], roofY, lin(80, 66, 54));
  }
}

function addOsmBuilding(B, rec, obstacles) {
  const ring = readRing(rec);
  if (!ring) return;
  let h = rec[0];
  let minH = rec[1] || 0;
  if (!(h > 0)) h = 10;
  if (minH < 0 || minH >= h) minH = 0;
  if (h - minH < 3) h = minH + 3;
  const { xs, zs } = ring;
  obstacles?.addRing(xs, zs, minH, h);
  const rng = mulberry32(hashInt(ring.cx, ring.cz, 17));
  const style = pickStyle(ring.cx, ring.cz, h);
  const t = 0.78 + rng() * 0.22;
  const tint = [t * (0.96 + rng() * 0.08), t * (0.96 + rng() * 0.08), t * (0.96 + rng() * 0.08)];
  const shBot = h > 60 ? 0.8 : 0.9;
  const roof = pickRoof(rng);
  let topXs = xs,
    topZs = zs,
    roofY = h;

  const crownInset = h > 200 && ring.area > 300 ? clamp(Math.sqrt(ring.area) * 0.055, 1.5, 5) : 0;
  const inner = crownInset ? offsetRing(xs, zs, -crownInset) : null;
  if (inner) {
    const hc = clamp(h * 0.08, 14, 36);
    const yS = h - hc;
    addWalls(B, xs, zs, minH, yS, style, tint, shBot, 1);
    addCap(B, xs, zs, [inner], yS, roof);
    addParapet(B, xs, zs, yS, roof);
    addWalls(B, inner.xs, inner.zs, yS, h, style, tint, 0.95, 1);
    topXs = inner.xs;
    topZs = inner.zs;
  } else {
    addWalls(B, xs, zs, minH, h, style, tint, shBot, 1);
  }
  addCap(B, topXs, topZs, [], h, roof);
  if (h > 200) {
    addParapet(B, topXs, topZs, h, ROOF_COLOURS[3]);
    roofY = h + 1.2;
  }
  addRoofEquipment(B, ring, roofY, h, style, rng, topXs, topZs);
  if (h > 200 && ring.area > 300) {
    const top = lin(170, 170, 172);
    const mech = Math.min(ring.maxx - ring.minx, ring.maxz - ring.minz) * 0.28;
    if (pointInRing(topXs, topZs, ring.cx, ring.cz)) {
      addBox(B, ring.cx, ring.cz, mech, mech, ring.ang, roofY, roofY + 8 + rng() * 6, top);
      if (h > 260) addBox(B, ring.cx, ring.cz, 1.4, 1.4, 0, roofY + 10, roofY + 10 + h * 0.1, top);
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Occupancy grid (20 m) of OSM footprints, used to keep filler out of mapped buildings
// ---------------------------------------------------------------------------------------------

function createOccupancy() {
  const n = Math.ceil((OCC_EXTENT * 2) / OCC_CELL);
  const grid = new Uint8Array(n * n);
  const cell = (v) => Math.floor((v + OCC_EXTENT) / OCC_CELL);
  const mark = (x, z) => {
    const i = cell(x),
      j = cell(z);
    if (i >= 0 && j >= 0 && i < n && j < n) grid[j * n + i] = 1;
  };
  return {
    at(x, z) {
      const i = cell(x),
        j = cell(z);
      return i >= 0 && j >= 0 && i < n && j < n && grid[j * n + i] === 1;
    },
    addRecord(rec) {
      const xs = [],
        zs = [];
      let minx = Infinity,
        maxx = -Infinity,
        minz = Infinity,
        maxz = -Infinity;
      for (let k = 2; k + 1 < rec.length; k += 2) {
        xs.push(rec[k]);
        zs.push(rec[k + 1]);
        minx = Math.min(minx, rec[k]);
        maxx = Math.max(maxx, rec[k]);
        minz = Math.min(minz, rec[k + 1]);
        maxz = Math.max(maxz, rec[k + 1]);
      }
      if (xs.length < 3) return;
      for (let i = 0; i < xs.length; i++) {
        const j = (i + 1) % xs.length;
        const len = Math.hypot(xs[j] - xs[i], zs[j] - zs[i]);
        const steps = Math.max(1, Math.ceil(len / (OCC_CELL * 0.5)));
        for (let s = 0; s <= steps; s++) mark(xs[i] + ((xs[j] - xs[i]) * s) / steps, zs[i] + ((zs[j] - zs[i]) * s) / steps);
      }
      const i0 = cell(minx),
        i1 = cell(maxx),
        j0 = cell(minz),
        j1 = cell(maxz);
      if ((i1 - i0 + 1) * (j1 - j0 + 1) > 6000) return; // enormous footprint: outline only
      for (let j = j0; j <= j1; j++) {
        const z = (j + 0.5) * OCC_CELL - OCC_EXTENT;
        for (let i = i0; i <= i1; i++) {
          const x = (i + 0.5) * OCC_CELL - OCC_EXTENT;
          if (pointInRing(xs, zs, x, z)) mark(x, z);
        }
      }
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Procedural filler
// ---------------------------------------------------------------------------------------------

function regionAngle(x, z) {
  if (x < -6500) return (29 * Math.PI) / 180;
  const t = 0.5 + 0.5 * Math.sin(x * 0.00042 + z * 0.00031 + 1.1);
  return (8 * t * Math.PI) / 180;
}

function makeUnitBox() {
  const faces = [
    // normal, origin, du, dv, aFace
    [[0, 0, 1], [-0.5, 0, 0.5], [1, 0, 0], [0, 1, 0], 0],
    [[0, 0, -1], [0.5, 0, -0.5], [-1, 0, 0], [0, 1, 0], 0],
    [[1, 0, 0], [0.5, 0, 0.5], [0, 0, -1], [0, 1, 0], 1],
    [[-1, 0, 0], [-0.5, 0, -0.5], [0, 0, 1], [0, 1, 0], 1],
    [[0, 1, 0], [-0.5, 1, 0.5], [1, 0, 0], [0, 0, -1], 2],
  ];
  const pos = [],
    nor = [],
    uv = [],
    face = [],
    idx = [];
  faces.forEach(([n, o, du, dv, f], fi) => {
    const corners = [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ];
    for (const [a, b] of corners) {
      pos.push(o[0] + du[0] * a + dv[0] * b, o[1] + du[1] * a + dv[1] * b, o[2] + du[2] * a + dv[2] * b);
      nor.push(...n);
      uv.push(a, b);
      face.push(f);
    }
    const base = fi * 4;
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.BufferAttribute(new Uint8Array(20 * 3).fill(255), 3, true));
  g.setAttribute('aUv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('aFace', new THREE.Float32BufferAttribute(face, 1));
  g.setIndex(idx);
  return g;
}

// Tint multipliers (linear) per filler wall style.
const HOUSE_STYLES = [
  [STYLE.BRICK, 0.5],
  [STYLE.LIMESTONE, 0.14],
  [STYLE.WHITE, 0.2],
  [STYLE.CONCRETE, 0.16],
];
const APT_STYLES = [
  [STYLE.BRICK, 0.45],
  [STYLE.LIMESTONE, 0.2],
  [STYLE.CONCRETE, 0.25],
  [STYLE.DECO, 0.1],
];

function pickWeighted(table, r) {
  let acc = 0;
  for (const [s, w] of table) {
    acc += w;
    if (r < acc) return s;
  }
  return table[0][0];
}

function fillerTiles(radius) {
  const tiles = [];
  const half = CHUNK * 0.75;
  const lo = Math.floor(-(radius + CHUNK) / CHUNK);
  const hi = Math.ceil((radius + CHUNK) / CHUNK);
  const manLo = Math.floor((MANHATTAN.x - 4000) / CHUNK);
  const manHi = Math.ceil((MANHATTAN.x + 4000) / CHUNK);
  const manLoZ = Math.floor((MANHATTAN.z - 4000) / CHUNK);
  const manHiZ = Math.ceil((MANHATTAN.z + 4000) / CHUNK);
  const seen = new Set();
  const consider = (tx, tz) => {
    const key = `${tx},${tz}`;
    if (seen.has(key)) return;
    const cx = (tx + 0.5) * CHUNK,
      cz = (tz + 0.5) * CHUNK;
    if (Math.hypot(cx, cz) < radius + half || Math.hypot(cx - MANHATTAN.x, cz - MANHATTAN.z) < 3000 + half) {
      seen.add(key);
      tiles.push([tx, tz]);
    }
  };
  for (let tz = lo; tz <= hi; tz++) for (let tx = lo; tx <= hi; tx++) consider(tx, tz);
  for (let tz = manLoZ; tz <= manHiZ; tz++) for (let tx = manLo; tx <= manHi; tx++) consider(tx, tz);
  return tiles;
}

/**
 * Generate filler instances for one 2 km tile. `emit(inst)` is optional (null = count only).
 * Returns the number of instances.
 */
function genFillerTile(ctx, tx, tz, mult, emit) {
  const { terrain, occ, radius } = ctx;
  const x0 = tx * CHUNK,
    z0 = tz * CHUNK;
  const cx = x0 + CHUNK / 2,
    cz = z0 + CHUNK / 2;
  const dFocus = Math.min(Math.hypot(cx, cz), Math.hypot(cx - MANHATTAN.x, cz - MANHATTAN.z));
  const base = dFocus < 4500 ? 30 : dFocus < 8000 ? 42 : dFocus < 11000 ? 60 : 80;
  const p = Math.round((base * mult) / 2) * 2;
  const sw = 12 + (p - 30) * 0.25; // street width
  const pitch = 2 * p + sw; // two lots plus a street
  const theta = Math.round((regionAngle(cx, cz) * 180) / Math.PI) * (Math.PI / 180);
  const ct = Math.cos(theta),
    st = Math.sin(theta);
  const us = [],
    ws = [];
  for (const [x, z] of [
    [x0, z0],
    [x0 + CHUNK, z0],
    [x0, z0 + CHUNK],
    [x0 + CHUNK, z0 + CHUNK],
  ]) {
    us.push(x * ct + z * st);
    ws.push(-x * st + z * ct);
  }
  const gu0 = Math.floor(Math.min(...us) / pitch) - 1,
    gu1 = Math.floor(Math.max(...us) / pitch) + 1;
  const gw0 = Math.floor(Math.min(...ws) / pitch) - 1,
    gw1 = Math.floor(Math.max(...ws) / pitch) + 1;
  const thetaKey = Math.round(theta * 573);
  const inManhattanZone = Math.hypot(cx - MANHATTAN.x, cz - MANHATTAN.z) < 3500;
  const pApt = inManhattanZone ? 0.4 : 0.08;
  let count = 0;

  for (let gu = gu0; gu <= gu1; gu++) {
    for (let gw = gw0; gw <= gw1; gw++) {
      for (let a = 0; a < 2; a++) {
        for (let b = 0; b < 2; b++) {
          const seed = hashInt(gu * 2 + a, gw * 2 + b, thetaKey + p);
          const rnd = mulberry32(seed);
          const jitter = p * 0.1;
          const u = gu * pitch + sw / 2 + a * p + p / 2 + (rnd() - 0.5) * 2 * jitter;
          const w = gw * pitch + sw / 2 + b * p + p / 2 + (rnd() - 0.5) * 2 * jitter;
          const x = u * ct - w * st;
          const z = u * st + w * ct;
          if (x < x0 || x >= x0 + CHUNK || z < z0 || z >= z0 + CHUNK) continue;
          if (rnd() < 0.07) continue; // empty lot
          if (Math.hypot(x, z) > radius && Math.hypot(x - MANHATTAN.x, z - MANHATTAN.z) > 3000) continue;
          if (!terrain.isLand(x, z) || terrain.isPark(x, z) || terrain.isAirport(x, z) || terrain.isWater(x, z)) continue;

          const apt = rnd() < pApt;
          const fw = p * (apt ? 0.7 + rnd() * 0.22 : 0.55 + rnd() * 0.3);
          const fd = p * (apt ? 0.7 + rnd() * 0.22 : 0.6 + rnd() * 0.3);
          // footprint corners must be on land and not on a mapped building
          const rot = -theta + (rnd() - 0.5) * 0.05;
          const cr = Math.cos(rot),
            sr = Math.sin(rot);
          let ok = !occ.at(x, z);
          for (let s = 0; ok && s < 4; s++) {
            const lx = (s & 1 ? 0.5 : -0.5) * fw,
              lz = (s & 2 ? 0.5 : -0.5) * fd;
            const px = x + lx * cr + lz * sr,
              pz = z - lx * sr + lz * cr;
            ok = terrain.isLand(px, pz) && !terrain.isWater(px, pz) && !occ.at(px, pz);
          }
          if (!ok) continue;

          count++;
          if (!emit) continue;
          let h;
          if (apt) h = inManhattanZone ? 22 + rnd() * 25 : 20 + rnd() * 15;
          else h = 6 + 8 * Math.pow(rnd(), 1.3);
          const style = pickWeighted(apt ? APT_STYLES : HOUSE_STYLES, rnd());
          const tintBase = 0.78 + rnd() * 0.3;
          let r = tintBase,
            g = tintBase,
            bl = tintBase;
          if (style === STYLE.BRICK) {
            r *= 1.05 + rnd() * 0.2;
            g *= 0.95 + rnd() * 0.1;
            bl *= 0.9 + rnd() * 0.12;
          } else if (style === STYLE.LIMESTONE || style === STYLE.DECO) {
            r *= 0.95 + rnd() * 0.1;
            g *= 0.92 + rnd() * 0.1;
            bl *= 0.85 + rnd() * 0.15;
          } else {
            const warm = rnd() - 0.5;
            r *= 1 + warm * 0.12;
            bl *= 1 - warm * 0.12;
          }
          emit(x, z, fw, h, fd, rot, style, r, g, bl);
        }
      }
    }
  }
  return count;
}

// ---------------------------------------------------------------------------------------------
// Build driver (generator so the async variant can slice it between event-loop turns)
// ---------------------------------------------------------------------------------------------

function* buildSteps(json, terrain, opts, out) {
  const quality = opts.quality === 'low' ? 'low' : 'high';
  const obstacles = opts?.obstacles ?? null;
  const atlas = createFacadeAtlas(quality === 'low' ? 1024 : 2048);
  const material = createFacadeMaterial(atlas);
  const group = new THREE.Group();
  group.name = 'buildings';
  const stats = { buildings: 0, instances: 0, triangles: 0, drawCalls: 0, vertices: 0, filler: { chunks: 0, spacingMultiplier: 1 } };
  out.object = group;
  out.stats = stats;
  out.material = material;
  out.update = () => {};
  yield 0.03;

  // --- bucket OSM footprints into 2 km chunks and rasterise the occupancy grid
  const list = Array.isArray(json?.buildings) ? json.buildings : [];
  const occ = createOccupancy();
  const chunks = new Map();
  for (let i = 0; i < list.length; i++) {
    const rec = list[i];
    if (!Array.isArray(rec) || rec.length < 8) continue;
    let n = 0;
    let minx = Infinity,
      maxx = -Infinity,
      minz = Infinity,
      maxz = -Infinity;
    for (let k = 2; k + 1 < rec.length; k += 2) {
      minx = Math.min(minx, rec[k]);
      maxx = Math.max(maxx, rec[k]);
      minz = Math.min(minz, rec[k + 1]);
      maxz = Math.max(maxz, rec[k + 1]);
      n++;
    }
    if (!n || !Number.isFinite(minx + minz + maxx + maxz)) continue;
    const key = (Math.floor((minx + maxx) / 2 / CHUNK) + 500) * 1000 + (Math.floor((minz + maxz) / 2 / CHUNK) + 500);
    let arr = chunks.get(key);
    if (!arr) chunks.set(key, (arr = []));
    arr.push(i);
    occ.addRecord(rec);
    if (i % 4000 === 3999) yield 0.03 + 0.07 * (i / list.length);
  }
  yield 0.1;

  // --- OSM chunk meshes
  const osmGroup = new THREE.Group();
  osmGroup.name = 'osm-buildings';
  group.add(osmGroup);
  let done = 0;
  const totalB = list.length || 1;
  for (const arr of chunks.values()) {
    const B = new GeoBuilder(8192);
    for (let q = 0; q < arr.length; q++) {
      addOsmBuilding(B, list[arr[q]], obstacles);
      stats.buildings++;
      if (q % 600 === 599) yield 0.1 + 0.5 * ((done + q) / totalB);
    }
    done += arr.length;
    if (B.n > 0) {
      const geom = B.build();
      const mesh = new THREE.Mesh(geom, material);
      mesh.matrixAutoUpdate = false;
      mesh.name = 'osm-chunk';
      osmGroup.add(mesh);
      stats.triangles += geom.index.count / 3;
      stats.vertices += geom.attributes.position.count;
      stats.drawCalls++;
    }
    yield 0.1 + 0.5 * (done / totalB);
  }

  // --- low-rise filler
  const fillerChunks = [];
  const fillerRadius = quality === 'low' ? 9000 : 14000;
  const cap = quality === 'low' ? 25000 : 70000;
  if (terrain) {
    const ctx = { terrain, occ, radius: fillerRadius };
    const tiles = fillerTiles(fillerRadius);
    let mult = 1;
    for (let iter = 0; iter < 8; iter++) {
      let total = 0;
      for (let t = 0; t < tiles.length; t++) {
        total += genFillerTile(ctx, tiles[t][0], tiles[t][1], mult, null);
        if (t % 8 === 7) yield 0.6 + 0.1 * (t / tiles.length);
      }
      if (total <= cap) break;
      mult *= Math.sqrt(total / cap) * 1.04;
    }
    stats.filler.spacingMultiplier = mult;
    yield 0.7;

    const unitBox = makeUnitBox();
    const group2 = new THREE.Group();
    group2.name = 'filler';
    group.add(group2);
    const rotM = new THREE.Matrix4();
    const quat = new THREE.Quaternion();
    const yAxis = new THREE.Vector3(0, 1, 0);
    const pos = new THREE.Vector3();
    const scl = new THREE.Vector3();
    for (let t = 0; t < tiles.length; t++) {
      const [tx, tz] = tiles[t];
      const items = [];
      genFillerTile(ctx, tx, tz, mult, (x, z, w, h, d, rot, style, r, g, b) => {
        items.push([x, z, w, h, d, rot, style, r, g, b]);
        // Same centre, size and Y rotation as the instance matrix composed below (unit box is centred on x/z, spans y 0..1).
        obstacles?.addBox(x, z, w, d, rot, 0, h);
      });
      if (items.length) {
        const geom = unitBox.clone();
        const tileAttr = new THREE.InstancedBufferAttribute(new Float32Array(items.length), 1);
        geom.setAttribute('aTile', tileAttr);
        const mesh = new THREE.InstancedMesh(geom, material, items.length);
        mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(items.length * 3), 3);
        for (let i = 0; i < items.length; i++) {
          const [x, z, w, h, d, rot, style, r, g, b] = items[i];
          quat.setFromAxisAngle(yAxis, rot);
          pos.set(x, 0, z);
          scl.set(w, h, d);
          rotM.compose(pos, quat, scl);
          mesh.setMatrixAt(i, rotM);
          mesh.instanceColor.setXYZ(i, r, g, b);
          tileAttr.setX(i, style);
        }
        mesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);
        mesh.matrixAutoUpdate = false;
        mesh.name = 'filler-chunk';
        mesh.computeBoundingSphere();
        group2.add(mesh);
        const ccx = (tx + 0.5) * CHUNK,
          ccz = (tz + 0.5) * CHUNK;
        fillerChunks.push({ mesh, x: ccx, z: ccz });
        stats.instances += items.length;
        stats.triangles += items.length * 10;
        stats.drawCalls++;
        stats.filler.chunks++;
      }
      if (t % 2 === 1) yield 0.7 + 0.3 * (t / tiles.length);
    }
  }

  const camPos = new THREE.Vector3();
  const maxDist = FILLER_MAX_DIST + CHUNK * 0.72;
  out.update = (camera) => {
    camera.getWorldPosition(camPos);
    for (const c of fillerChunks) c.mesh.visible = Math.hypot(camPos.x - c.x, camPos.z - c.z) < maxDist;
  };
  yield 1;
}

function finish(out) {
  return { object: out.object, update: out.update, stats: out.stats };
}

export function createBuildings(buildingsJson, terrain, opts = {}) {
  const out = {};
  for (const p of buildSteps(buildingsJson, terrain, opts, out)) void p;
  return finish(out);
}

/**
 * Same as createBuildings, but yields to the event loop between small slices of work (about 8 ms each) so the
 * page stays responsive. `opts.onProgress(0..1)` is called after each slice.
 */
export async function createBuildingsAsync(buildingsJson, terrain, opts = {}) {
  const out = {};
  const onProgress = opts.onProgress;
  let last = performance.now();
  for (const p of buildSteps(buildingsJson, terrain, opts, out)) {
    if (onProgress) onProgress(Math.min(1, p));
    if (performance.now() - last > 8) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      last = performance.now();
    }
  }
  if (onProgress) onProgress(1);
  return finish(out);
}
