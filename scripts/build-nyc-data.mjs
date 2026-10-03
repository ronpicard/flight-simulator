// Builds the NYC scenery data in public/data/ from OpenStreetMap (Overpass API).
// Run with `npm run data`. Raw Overpass responses are cached in scripts/.cache/, so reruns are offline.
//
// Outputs: nyc-mask.png, nyc-meta.json, nyc-buildings.json, lga-airport.json.
//
// Coordinates: every point is projected with `project` from src/world/geo.js
// (world frame: +X east, +Y up, -Z north, 1 unit = 1 m).
//
// Footprint winding convention: rings are counter-clockwise when viewed from above (+Y), with
// north up and east right on screen. Because -Z is north, that is a NEGATIVE shoelace sum
// (sum of x_i*z_(i+1) - x_(i+1)*z_i) in (x, z), i.e. clockwise when x/z are plotted as plain
// 2D axes. Triangulated caps with this winding have +Y normals. Rings are open (no repeated
// first point) and rounded to 0.1 m.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { project } from '../src/world/geo.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CACHE_DIR = path.join(ROOT, 'scripts', '.cache');
const OUT_DIR = path.join(ROOT, 'public', 'data');

const ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];
const USER_AGENT = 'flight-simulator-data-builder (https://github.com/; one-off OSM extract)';
const MAX_ROUNDS = 8;
// Small queries declare small resource limits: busy Overpass servers reject queries that reserve
// 1 GB / 300 s with HTTP 504 even when the answer is tiny.
const SMALL_HEADER = '[out:json][timeout:90][maxsize:268435456]';
const HEADER = '[out:json][timeout:300][maxsize:1073741824]';

const BOUNDS = { south: 40.56, north: 40.92, west: -74.12, east: -73.7 };
const BLD_BOX = { south: 40.69, north: 40.83, west: -74.05, east: -73.9 };
const LGA_BOX = { south: 40.764, north: 40.792, west: -73.892, east: -73.852 };
const MASK_SIZE = 4096;
const PREVIEW_SIZE = 1024;
const MIN_BUILDING_HEIGHT = 25;
const OUTSIDE_MANHATTAN_MIN_HEIGHT = 40;
const BUILDINGS_TARGET_BYTES = 6 * 1024 * 1024;
const MAX_REASONABLE_HEIGHT = 700;
const DP_TOLERANCE = 0.6;
const MIN_AREA = 40;

const WATER_SEEDS = [
  [40.67, -74.04],
  [40.6, -74.03],
  [40.57, -73.9],
  [40.61, -73.84],
  [40.76, -74.0],
  [40.74, -73.97],
  [40.765, -73.86],
  [40.83, -73.76],
  [40.8, -73.8],
  [40.79, -73.93],
];
// The bottom row crosses land too (Staten Island, the tip of the Rockaway peninsula), and the
// coastline cannot fence that land in because the bounds cut it. Bottom-row seeds are therefore
// sampled every few pixels and kept only where the coastline orientation says "water".
const BOTTOM_SEED_STEP = 4;

const bboxStr = (b) => `(${b.south},${b.west},${b.north},${b.east})`;
const r1 = (v) => Math.round(v * 10) / 10;
const log = (...a) => console.log(...a);

// ---------------------------------------------------------------------------------------------
// Overpass
// ---------------------------------------------------------------------------------------------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function queryEndpoint(endpoint, name, query) {
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'User-Agent': USER_AGENT,
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: 'data=' + encodeURIComponent(query),
    signal: AbortSignal.timeout(6 * 60 * 1000),
  });
  if (!res.ok) {
    const text = (await res.text()).slice(0, 200).replace(/\s+/g, ' ');
    const err = new Error(`HTTP ${res.status} ${res.statusText} ${text}`);
    err.status = res.status;
    throw err;
  }
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch (e) {
    throw new Error(`response is not JSON (${text.slice(0, 120).replace(/\s+/g, ' ')})`, { cause: e });
  }
  validateOverpass(name, json);
  return text;
}

function validateOverpass(name, json) {
  if (!json || typeof json !== 'object' || !Array.isArray(json.elements)) {
    throw new Error(`query "${name}": response has no "elements" array`);
  }
  if (typeof json.remark === 'string' && /error|out of memory|timed out/i.test(json.remark)) {
    throw new Error(`query "${name}": Overpass remark: ${json.remark}`);
  }
}

async function overpass(name, body, header = HEADER) {
  const query = `${header};\n${body}\n`;
  const file = path.join(CACHE_DIR, `${name}.json`);
  const qfile = path.join(CACHE_DIR, `${name}.query.txt`);
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  if (fs.existsSync(file) && fs.existsSync(qfile) && fs.readFileSync(qfile, 'utf8') === query) {
    const json = JSON.parse(fs.readFileSync(file, 'utf8'));
    validateOverpass(name, json);
    log(`  [cache] ${name}: ${json.elements.length} elements`);
    return json;
  }
  let lastErr;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    for (const endpoint of ENDPOINTS) {
      const t0 = Date.now();
      try {
        log(`  [fetch] ${name} from ${new URL(endpoint).host} ...`);
        const text = await queryEndpoint(endpoint, name, query);
        fs.writeFileSync(file, text);
        fs.writeFileSync(qfile, query);
        const json = JSON.parse(text);
        log(`  [fetch] ${name}: ${json.elements.length} elements, ${(text.length / 1048576).toFixed(1)} MB, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
        return json;
      } catch (e) {
        lastErr = e;
        log(`  [fetch] ${name} failed on ${new URL(endpoint).host}: ${e.message}`);
      }
    }
    if (round < MAX_ROUNDS - 1) {
      // Overpass answers 429/504 when it is busy; back off before the next round.
      const wait = 20 * (round + 1);
      log(`  waiting ${wait} s before retrying ...`);
      await sleep(wait * 1000);
    }
  }
  throw new Error(
    `Overpass query "${name}" failed on all endpoints (last error: ${lastErr && lastErr.message}). ` +
      'Retry `npm run data` later; successful queries are cached in scripts/.cache/.',
    { cause: lastErr },
  );
}

// ---------------------------------------------------------------------------------------------
// Geometry helpers
// ---------------------------------------------------------------------------------------------

const keyOf = (p) => `${p[0]},${p[1]}`;

// Join way chains ([lat, lon] arrays) into closed rings (returned without the repeated end point).
function stitchRings(chains) {
  const endMap = new Map();
  chains.forEach((c, i) => {
    for (const p of [c[0], c[c.length - 1]]) {
      const k = keyOf(p);
      if (!endMap.has(k)) endMap.set(k, []);
      endMap.get(k).push(i);
    }
  });
  const used = new Array(chains.length).fill(false);
  const rings = [];
  for (let i = 0; i < chains.length; i++) {
    if (used[i]) continue;
    used[i] = true;
    let ring = chains[i].slice();
    while (keyOf(ring[0]) !== keyOf(ring[ring.length - 1])) {
      const k = keyOf(ring[ring.length - 1]);
      const next = (endMap.get(k) || []).find((j) => !used[j]);
      if (next === undefined) break;
      used[next] = true;
      let c = chains[next];
      if (keyOf(c[0]) !== k) c = c.slice().reverse();
      ring = ring.concat(c.slice(1));
    }
    if (ring.length >= 4 && keyOf(ring[0]) === keyOf(ring[ring.length - 1])) {
      rings.push(ring.slice(0, -1));
    }
  }
  return rings;
}

function wayRing(el) {
  const g = el.geometry;
  if (!g || g.length < 4) return null;
  const a = g[0];
  const b = g[g.length - 1];
  if (!a || !b || a.lat !== b.lat || a.lon !== b.lon) return null;
  return g.slice(0, -1).map((p) => [p.lat, p.lon]);
}

// Polygon rings of a way or multipolygon relation, as [lat, lon] arrays.
function elementRings(el) {
  if (el.type === 'way') {
    const r = wayRing(el);
    return { outer: r ? [r] : [], inner: [] };
  }
  if (el.type === 'relation' && el.tags && el.tags.type === 'multipolygon') {
    const outerChains = [];
    const innerChains = [];
    for (const m of el.members || []) {
      if (m.type !== 'way' || !m.geometry || m.geometry.length < 2) continue;
      if (m.geometry.some((p) => !p)) continue;
      const chain = m.geometry.map((p) => [p.lat, p.lon]);
      (m.role === 'inner' ? innerChains : outerChains).push(chain);
    }
    return { outer: stitchRings(outerChains), inner: stitchRings(innerChains) };
  }
  return { outer: [], inner: [] };
}

// Shoelace sum in (x, z). Negative = counter-clockwise when viewed from above (+Y).
function signedSum(ring) {
  let s = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    s += a[0] * b[1] - b[0] * a[1];
  }
  return s;
}
const ringArea = (ring) => Math.abs(signedSum(ring)) / 2;

function ringCentroid(ring) {
  let a = 0;
  let cx = 0;
  let cz = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i];
    const q = ring[(i + 1) % ring.length];
    const w = p[0] * q[1] - q[0] * p[1];
    a += w;
    cx += (p[0] + q[0]) * w;
    cz += (p[1] + q[1]) * w;
  }
  if (Math.abs(a) < 1e-9) {
    const n = ring.length;
    return [ring.reduce((s, p) => s + p[0], 0) / n, ring.reduce((s, p) => s + p[1], 0) / n];
  }
  return [cx / (3 * a), cz / (3 * a)];
}

function pointInRing(x, z, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i];
    const [xj, zj] = ring[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

function distToSegment(p, a, b) {
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  const l2 = dx * dx + dz * dz;
  let t = l2 === 0 ? 0 : ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / l2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dz));
}

function simplifyPolyline(pts, tol) {
  if (pts.length < 3) return pts.slice();
  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop();
    let maxD = 0;
    let idx = -1;
    for (let i = s + 1; i < e; i++) {
      const d = distToSegment(pts[i], pts[s], pts[e]);
      if (d > maxD) {
        maxD = d;
        idx = i;
      }
    }
    if (idx >= 0 && maxD > tol) {
      keep[idx] = 1;
      stack.push([s, idx], [idx, e]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

// Douglas-Peucker on an open ring: split at the point farthest from the first point.
function simplifyRing(ring, tol) {
  if (ring.length < 4) return ring.slice();
  let far = 1;
  let best = -1;
  for (let i = 1; i < ring.length; i++) {
    const d = Math.hypot(ring[i][0] - ring[0][0], ring[i][1] - ring[0][1]);
    if (d > best) {
      best = d;
      far = i;
    }
  }
  const a = simplifyPolyline(ring.slice(0, far + 1), tol);
  const b = simplifyPolyline(ring.slice(far).concat([ring[0]]), tol);
  return a.concat(b.slice(1, -1));
}

// Project a [lat, lon] ring, simplify, drop tiny rings, force CCW from above. Returns null if dropped.
function prepareFootprint(latLonRing) {
  const proj = latLonRing.map(([lat, lon]) => {
    const p = project(lat, lon);
    return [p.x, p.z];
  });
  const ring = simplifyRing(proj, DP_TOLERANCE);
  if (ring.length < 3 || ringArea(ring) < MIN_AREA) return null;
  if (signedSum(ring) > 0) ring.reverse();
  return ring.map(([x, z]) => [r1(x), r1(z)]);
}

function parseLength(s) {
  if (s == null) return null;
  const t = String(s).trim().toLowerCase();
  let m = t.match(/^(\d+(?:\.\d+)?)\s*(?:m|meters?|metres?)?$/);
  if (m) return Number(m[1]);
  m = t.match(/^(\d+(?:\.\d+)?)\s*(?:ft|feet|foot|')$/);
  if (m) return Number(m[1]) * 0.3048;
  m = t.match(/^(\d+)\s*'\s*(\d+(?:\.\d+)?)\s*(?:"|in)?$/);
  if (m) return (Number(m[1]) * 12 + Number(m[2])) * 0.0254;
  return null;
}

// ---------------------------------------------------------------------------------------------
// Mask rasterisation
// ---------------------------------------------------------------------------------------------

const W = MASK_SIZE;
const H = MASK_SIZE;
const toPx = (lat, lon) => [
  ((lon - BOUNDS.west) / (BOUNDS.east - BOUNDS.west)) * W,
  ((BOUNDS.north - lat) / (BOUNDS.north - BOUNDS.south)) * H,
];

// Even-odd scanline fill of all rings together (outer rings plus inner rings = holes).
function fillRings(plane, rings) {
  let minY = Infinity;
  let maxY = -Infinity;
  const pts = rings.map((r) => r.map(([lat, lon]) => toPx(lat, lon)));
  for (const r of pts) {
    for (const p of r) {
      if (p[1] < minY) minY = p[1];
      if (p[1] > maxY) maxY = p[1];
    }
  }
  const y0 = Math.max(0, Math.floor(minY));
  const y1 = Math.min(H - 1, Math.ceil(maxY));
  if (!(y1 >= y0)) return;
  const rows = new Array(y1 - y0 + 1);
  for (const r of pts) {
    for (let i = 0; i < r.length; i++) {
      const a = r[i];
      const b = r[(i + 1) % r.length];
      if (a[1] === b[1]) continue;
      const lo = a[1] < b[1] ? a : b;
      const hi = a[1] < b[1] ? b : a;
      // Scanline y + 0.5 crosses the edge when lo.y <= y + 0.5 < hi.y.
      const ys = Math.max(y0, Math.ceil(lo[1] - 0.5));
      const ye = Math.min(y1, Math.ceil(hi[1] - 0.5) - 1);
      for (let y = ys; y <= ye; y++) {
        const t = (y + 0.5 - lo[1]) / (hi[1] - lo[1]);
        const x = lo[0] + t * (hi[0] - lo[0]);
        (rows[y - y0] || (rows[y - y0] = [])).push(x);
      }
    }
  }
  for (let y = y0; y <= y1; y++) {
    const xs = rows[y - y0];
    if (!xs || xs.length < 2) continue;
    xs.sort((a, b) => a - b);
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const xa = Math.max(0, Math.ceil(xs[i] - 0.5));
      const xb = Math.min(W - 1, Math.ceil(xs[i + 1] - 0.5) - 1);
      if (xb >= xa) plane.fill(255, y * W + xa, y * W + xb + 1);
    }
  }
}

function fillElements(plane, elements) {
  for (const el of elements) {
    const { outer, inner } = elementRings(el);
    if (outer.length) fillRings(plane, outer.concat(inner));
  }
}

// Liang-Barsky clip of a segment to the raster, in float pixel coordinates.
function clipSegment(x0, y0, x1, y1) {
  let t0 = 0;
  let t1 = 1;
  const dx = x1 - x0;
  const dy = y1 - y0;
  const p = [-dx, dx, -dy, dy];
  const q = [x0, W - 1e-6 - x0, y0, H - 1e-6 - y0];
  for (let i = 0; i < 4; i++) {
    if (p[i] === 0) {
      if (q[i] < 0) return null;
    } else {
      const t = q[i] / p[i];
      if (p[i] < 0) {
        if (t > t1) return null;
        if (t > t0) t0 = t;
      } else {
        if (t < t0) return null;
        if (t < t1) t1 = t;
      }
    }
  }
  return [x0 + t0 * dx, y0 + t0 * dy, x0 + t1 * dx, y0 + t1 * dy];
}

// Bresenham that also sets the corner pixel on every diagonal step, so the line is
// 4-connected and blocks both 4- and 8-connected fills.
function drawBlockingLine(plane, ax, ay, bx, by) {
  const c = clipSegment(ax, ay, bx, by);
  if (!c) return;
  let x0 = Math.floor(c[0]);
  let y0 = Math.floor(c[1]);
  const x1 = Math.floor(c[2]);
  const y1 = Math.floor(c[3]);
  const dx = Math.abs(x1 - x0);
  const dy = -Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  const set = (x, y) => {
    if (x >= 0 && x < W && y >= 0 && y < H) plane[y * W + x] = 255;
  };
  for (;;) {
    set(x0, y0);
    if (x0 === x1 && y0 === y1) break;
    const e2 = 2 * err;
    let mx = false;
    let my = false;
    if (e2 >= dy) {
      err += dy;
      x0 += sx;
      mx = true;
    }
    if (e2 <= dx) {
      err += dx;
      y0 += sy;
      my = true;
    }
    if (mx && my) set(x0 - sx, y0);
  }
}

function floodWater(water, coast, seeds) {
  const queue = new Int32Array(W * H);
  let head = 0;
  let tail = 0;
  for (const idx of seeds) {
    if (coast[idx] || water[idx]) continue;
    water[idx] = 255;
    queue[tail++] = idx;
  }
  while (head < tail) {
    const idx = queue[head++];
    const x = idx % W;
    const y = (idx - x) / W;
    if (x > 0) {
      const n = idx - 1;
      if (!water[n] && !coast[n]) {
        water[n] = 255;
        queue[tail++] = n;
      }
    }
    if (x < W - 1) {
      const n = idx + 1;
      if (!water[n] && !coast[n]) {
        water[n] = 255;
        queue[tail++] = n;
      }
    }
    if (y > 0) {
      const n = idx - W;
      if (!water[n] && !coast[n]) {
        water[n] = 255;
        queue[tail++] = n;
      }
    }
    if (y < H - 1) {
      const n = idx + W;
      if (!water[n] && !coast[n]) {
        water[n] = 255;
        queue[tail++] = n;
      }
    }
  }
}

// OSM coastlines have land on the left and water on the right. Returns true if (lat, lon)
// is on the water side of the nearest coastline segment (or if no segment is within 3 km).
function seedIsWater(segs, lat, lon) {
  const p = project(lat, lon);
  const px = p.x;
  const py = -p.z; // north
  let best = Infinity;
  let side = 0;
  for (let i = 0; i < segs.length; i += 4) {
    const ax = segs[i];
    const ay = segs[i + 1];
    const dx = segs[i + 2] - ax;
    const dy = segs[i + 3] - ay;
    const l2 = dx * dx + dy * dy;
    let t = l2 === 0 ? 0 : ((px - ax) * dx + (py - ay) * dy) / l2;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const ex = px - (ax + t * dx);
    const ey = py - (ay + t * dy);
    const d = ex * ex + ey * ey;
    if (d < best) {
      best = d;
      side = dx * (py - ay) - dy * (px - ax);
    }
  }
  if (best > 3000 * 3000) return true;
  return side < 0;
}

// ---------------------------------------------------------------------------------------------
// PNG encoding
// ---------------------------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

// pixels: Uint8Array of width*height*3 (RGB, row 0 = top).
function encodePng(width, height, pixels) {
  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter type 0 (none)
    Buffer.from(pixels.buffer, pixels.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type: RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---------------------------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------------------------

const GREEN_QUERIES = {
  'osm-green-leisure': '["leisure"~"^(park|golf_course|nature_reserve|garden|pitch)$"]',
  'osm-green-landuse': '["landuse"~"^(grass|forest|cemetery|recreation_ground|meadow|village_green)$"]',
  'osm-green-natural': '["natural"~"^(wood|scrub|grassland|heath)$"]',
};

function waysAndRelations(filter, box) {
  const b = bboxStr(box);
  return `(\n  way${filter}${b};\n  relation${filter}${b};\n);\nout geom;`;
}

async function buildMask(summary) {
  log('Mask: fetching OSM data');
  const b = bboxStr(BOUNDS);
  const coastJson = await overpass('osm-coast', `way["natural"="coastline"]${b};\nout geom;`);
  const waterJson = await overpass(
    'osm-water',
    `(\n  way["natural"="water"]${b};\n  way["waterway"="riverbank"]${b};\n  relation["natural"="water"]${b};\n  relation["waterway"="riverbank"]${b};\n);\nout geom;`,
  );
  const greenElements = [];
  for (const [name, filter] of Object.entries(GREEN_QUERIES)) {
    const j = await overpass(name, waysAndRelations(filter, BOUNDS));
    greenElements.push(...j.elements);
  }
  const airportJson = await overpass('osm-aerodrome', waysAndRelations('["aeroway"="aerodrome"]', BOUNDS));

  log('Mask: rasterising');
  const coast = new Uint8Array(W * H);
  const water = new Uint8Array(W * H);
  const green = new Uint8Array(W * H);
  const airport = new Uint8Array(W * H);

  const segs = [];
  let coastWays = 0;
  for (const el of coastJson.elements) {
    if (el.type !== 'way' || !el.geometry || el.geometry.length < 2) continue;
    coastWays++;
    for (let i = 0; i + 1 < el.geometry.length; i++) {
      const a = el.geometry[i];
      const c = el.geometry[i + 1];
      if (!a || !c) continue;
      const pa = toPx(a.lat, a.lon);
      const pc = toPx(c.lat, c.lon);
      drawBlockingLine(coast, pa[0], pa[1], pc[0], pc[1]);
      const ma = project(a.lat, a.lon);
      const mc = project(c.lat, c.lon);
      segs.push(ma.x, -ma.z, mc.x, -mc.z);
    }
  }
  if (coastWays === 0) throw new Error('coastline query returned no ways; cannot build the water mask');

  // Seeds.
  const seeds = [];
  const rejected = [];
  for (const [lat, lon] of WATER_SEEDS) {
    if (!seedIsWater(segs, lat, lon)) {
      rejected.push([lat, lon]);
      continue;
    }
    const [px, py] = toPx(lat, lon);
    seeds.push(Math.floor(py) * W + Math.floor(px));
  }
  if (rejected.length) {
    log(`  WARNING: ${rejected.length} water seed(s) lie on the land side of the coastline and were skipped: ${rejected.map((s) => s.join(',')).join(' ')}`);
  }
  let bottomSeeds = 0;
  for (let x = 0; x < W; x += BOTTOM_SEED_STEP) {
    const lon = BOUNDS.west + ((x + 0.5) / W) * (BOUNDS.east - BOUNDS.west);
    if (!seedIsWater(segs, BOUNDS.south + 1e-5, lon)) continue;
    seeds.push((H - 1) * W + x);
    bottomSeeds++;
  }

  floodWater(water, coast, seeds);

  // Coastline pixels become water when most of their (non-coastline) neighbours are water.
  const toWater = [];
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const idx = y * W + x;
      if (!coast[idx]) continue;
      let w = 0;
      let l = 0;
      const nb = [
        x > 0 ? idx - 1 : -1,
        x < W - 1 ? idx + 1 : -1,
        y > 0 ? idx - W : -1,
        y < H - 1 ? idx + W : -1,
      ];
      for (const n of nb) {
        if (n < 0 || coast[n]) continue;
        if (water[n]) w++;
        else l++;
      }
      if (w > 0 && w >= l) toWater.push(idx);
    }
  }
  for (const idx of toWater) water[idx] = 255;

  // Inland water polygons.
  fillElements(water, waterJson.elements);
  // Vegetation and airport.
  fillElements(green, greenElements);
  fillElements(airport, airportJson.elements);
  for (let i = 0; i < green.length; i++) if (water[i]) green[i] = 0;

  let waterPx = 0;
  let greenPx = 0;
  let airportPx = 0;
  for (let i = 0; i < water.length; i++) {
    if (water[i]) waterPx++;
    if (green[i]) greenPx++;
    if (airport[i]) airportPx++;
  }
  summary.mask = {
    coastWays,
    seedsUsed: seeds.length - bottomSeeds,
    bottomSeeds,
    seedsRejected: rejected.length,
    waterPct: ((100 * waterPx) / (W * H)).toFixed(1),
    greenPct: ((100 * greenPx) / (W * H)).toFixed(1),
    airportPct: ((100 * airportPx) / (W * H)).toFixed(2),
  };
  return { water, green, airport };
}

function heightFromTags(tags) {
  const h = parseLength(tags.height);
  if (h == null || !(h > 0) || h > MAX_REASONABLE_HEIGHT) return null;
  return h;
}

async function buildBuildings(summary) {
  log('Buildings: fetching OSM data');
  const b = bboxStr(BLD_BOX);
  // Ways and relations are separate queries: the relation query is much slower and a combined
  // one tends to time out on busy Overpass servers.
  const wayJson = await overpass(
    'osm-buildings',
    `(\n  way["building"]["height"]${b};\n  way["building:part"]["height"]${b};\n);\nout geom;`,
  );
  const relJson = await overpass(
    'osm-buildings-rel',
    `(\n  relation["building"]["height"]${b};\n  relation["building:part"]["height"]${b};\n);\nout geom;`,
  );
  const json = { elements: wayJson.elements.concat(relJson.elements) };

  const stats = { elements: json.elements.length, badHeight: 0, belowMin: 0, noRing: 0, tiny: 0, outlinesDropped: 0 };
  const items = []; // { part, h, minH, ring (projected, prepared), ringRaw (projected), lon }
  for (const el of json.elements) {
    const tags = el.tags || {};
    if (!tags.building && !tags['building:part']) continue;
    const h = heightFromTags(tags);
    if (h == null) {
      stats.badHeight++;
      continue;
    }
    if (h < MIN_BUILDING_HEIGHT) {
      stats.belowMin++;
      continue;
    }
    let minH = parseLength(tags.min_height);
    if (minH == null || !(minH >= 0) || minH >= h) minH = 0;
    const { outer } = elementRings(el);
    if (!outer.length) {
      stats.noRing++;
      continue;
    }
    for (const latLon of outer) {
      const raw = latLon.map(([lat, lon]) => {
        const p = project(lat, lon);
        return [p.x, p.z];
      });
      const ring = prepareFootprint(latLon);
      if (!ring) {
        stats.tiny++;
        continue;
      }
      const c = ringCentroid(raw);
      items.push({
        part: Boolean(tags['building:part']),
        h,
        minH,
        ring,
        raw,
        centroid: c,
        lon: latLon.reduce((s, p) => s + p[1], 0) / latLon.length,
        bbox: [
          Math.min(...raw.map((p) => p[0])),
          Math.min(...raw.map((p) => p[1])),
          Math.max(...raw.map((p) => p[0])),
          Math.max(...raw.map((p) => p[1])),
        ],
      });
    }
  }

  // Drop building outlines that contain the centroid of any kept building:part.
  const parts = items.filter((i) => i.part);
  const kept = [];
  for (const it of items) {
    if (!it.part) {
      const bb = it.bbox;
      const hit = parts.some((p) => {
        const [cx, cz] = p.centroid;
        return cx >= bb[0] && cx <= bb[2] && cz >= bb[1] && cz <= bb[3] && pointInRing(cx, cz, it.raw);
      });
      if (hit) {
        stats.outlinesDropped++;
        continue;
      }
    }
    kept.push(it);
  }

  const serialise = (list) =>
    '{"buildings":[\n' +
    list.map((i) => JSON.stringify([r1(i.h), r1(i.minH), ...i.ring.flat()])).join(',\n') +
    '\n]}\n';

  let list = kept;
  let text = serialise(list);
  stats.thresholdRaisedOutsideManhattan = false;
  stats.countBeforeRaise = list.length;
  stats.bytesBeforeRaise = Buffer.byteLength(text);
  if (Buffer.byteLength(text) > BUILDINGS_TARGET_BYTES) {
    list = kept.filter((i) => {
      const outside = i.lon > -73.94 || i.lon < -74.02;
      return !outside || i.h >= OUTSIDE_MANHATTAN_MIN_HEIGHT;
    });
    text = serialise(list);
    stats.thresholdRaisedOutsideManhattan = true;
  }
  fs.writeFileSync(path.join(OUT_DIR, 'nyc-buildings.json'), text);
  stats.written = list.length;
  stats.bytes = Buffer.byteLength(text);
  summary.buildings = stats;
  return list.map((i) => i.centroid);
}

async function buildLga(summary) {
  log('LGA: fetching OSM data');
  const b = bboxStr(LGA_BOX);
  // Two small queries; the combined union was rejected with HTTP 504 by busy servers.
  const mainJson = await overpass(
    'osm-lga',
    `(\n  way["aeroway"~"^(runway|taxiway|apron)$"]${b};\n  way["building"]${b};\n);\nout geom;`,
    SMALL_HEADER,
  );
  const towerJson = await overpass(
    'osm-lga-tower',
    `(\n  node["aeroway"="control_tower"]${b};\n  way["aeroway"="control_tower"]${b};\n  node["man_made"="tower"]${b};\n  way["man_made"="tower"]${b};\n);\nout geom;`,
    SMALL_HEADER,
  );
  const json = { elements: mainJson.elements.concat(towerJson.elements) };

  const inBox = (lat, lon) =>
    lat >= LGA_BOX.south && lat <= LGA_BOX.north && lon >= LGA_BOX.west && lon <= LGA_BOX.east;
  const projPts = (geom) =>
    geom.filter(Boolean).map((p) => {
      const q = project(p.lat, p.lon);
      return [r1(q.x), r1(q.z)];
    });

  const runways = [];
  const taxiways = [];
  const aprons = [];
  const terminals = [];
  const towerCandidates = [];
  let skipped = 0;

  for (const el of json.elements) {
    const tags = el.tags || {};
    if (el.type === 'way' && el.geometry && el.geometry.length >= 2) {
      if (tags.aeroway === 'runway') {
        if (wayRing(el)) {
          skipped++; // area runway; the simulator wants centre lines
        } else {
          const pts = projPts(el.geometry);
          let best = -1;
          let ends = [pts[0], pts[pts.length - 1]];
          for (let i = 0; i < pts.length; i++) {
            for (let j = i + 1; j < pts.length; j++) {
              const d = Math.hypot(pts[i][0] - pts[j][0], pts[i][1] - pts[j][1]);
              if (d > best) {
                best = d;
                ends = [pts[i], pts[j]];
              }
            }
          }
          const width = parseLength(tags.width);
          runways.push({ ref: tags.ref || '', width: r1(width > 0 ? width : 45.7), ends });
        }
      } else if (tags.aeroway === 'taxiway') {
        const width = parseLength(tags.width);
        taxiways.push({ ref: tags.ref || '', width: r1(width > 0 ? width : 22.9), points: projPts(el.geometry) });
      } else if (tags.aeroway === 'apron') {
        const ring = wayRing(el);
        if (ring) {
          aprons.push(ring.map(([lat, lon]) => {
            const q = project(lat, lon);
            return [r1(q.x), r1(q.z)];
          }));
        }
      }
      if (tags.building) {
        const ring = wayRing(el);
        if (ring) {
          const fp = prepareFootprint(ring);
          if (fp) {
            let height = parseLength(tags.height);
            if (!(height > 0)) {
              const levels = Number(tags['building:levels']);
              height = levels > 0 ? levels * 4 : 12;
            }
            terminals.push({ height: r1(height), ring: fp });
          }
        }
      }
      if (tags.aeroway === 'control_tower' || tags.man_made === 'tower') {
        const g = el.geometry.filter(Boolean);
        const lat = g.reduce((s, p) => s + p.lat, 0) / g.length;
        const lon = g.reduce((s, p) => s + p.lon, 0) / g.length;
        if (inBox(lat, lon)) towerCandidates.push({ lat, lon, tags });
      }
    } else if (el.type === 'node' && inBox(el.lat, el.lon)) {
      if (tags.aeroway === 'control_tower' || tags.man_made === 'tower') {
        towerCandidates.push({ lat: el.lat, lon: el.lon, tags });
      }
    }
  }

  // Prefer an explicit control tower (aeroway=control_tower, or a tower tagged as aircraft control
  // service); otherwise fall back to the first man_made=tower (which may be an unrelated mast).
  const isControl = (c) =>
    c.tags.aeroway === 'control_tower' || c.tags.aeroway === 'tower' || c.tags.service === 'aircraft_control';
  const t = towerCandidates.find(isControl) || towerCandidates[0];
  let tower = null;
  if (t) {
    const p = project(t.lat, t.lon);
    const h = parseLength(t.tags.height);
    tower = { x: r1(p.x), z: r1(p.z), height: r1(h > 0 ? h : 71) };
  }

  const text = JSON.stringify({ runways, taxiways, aprons, terminals, tower });
  fs.writeFileSync(path.join(OUT_DIR, 'lga-airport.json'), text);
  summary.lga = {
    runways,
    taxiways: taxiways.length,
    aprons: aprons.length,
    terminals: terminals.length,
    tower,
    areaRunwaysSkipped: skipped,
    bytes: Buffer.byteLength(text),
  };
}

function writeMaskFiles({ water, green, airport }, buildingCentroids, meta) {
  const rgb = new Uint8Array(W * H * 3);
  for (let i = 0; i < W * H; i++) {
    rgb[i * 3] = water[i];
    rgb[i * 3 + 1] = green[i];
    rgb[i * 3 + 2] = airport[i];
  }
  const png = encodePng(W, H, rgb);
  fs.writeFileSync(path.join(OUT_DIR, 'nyc-mask.png'), png);

  // Preview: 4x4 block majority, buildings as red pixels.
  const S = PREVIEW_SIZE;
  const f = W / S;
  const prev = new Uint8Array(S * S * 3);
  const half = (f * f) / 2;
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      let r = 0;
      let g = 0;
      let bl = 0;
      for (let dy = 0; dy < f; dy++) {
        for (let dx = 0; dx < f; dx++) {
          const idx = (y * f + dy) * W + x * f + dx;
          if (water[idx]) r++;
          if (green[idx]) g++;
          if (airport[idx]) bl++;
        }
      }
      let c = [222, 205, 160]; // land
      if (r >= half) c = [60, 120, 200];
      else if (bl >= half) c = [170, 170, 170];
      else if (g >= half) c = [80, 160, 80];
      prev.set(c, (y * S + x) * 3);
    }
  }
  const { minX, maxX, minZ, maxZ } = meta.bounds;
  for (const [cx, cz] of buildingCentroids) {
    const px = Math.floor(((cx - minX) / (maxX - minX)) * S);
    const py = Math.floor(((cz - minZ) / (maxZ - minZ)) * S);
    if (px >= 0 && px < S && py >= 0 && py < S) prev.set([255, 0, 0], (py * S + px) * 3);
  }
  fs.writeFileSync(path.join(CACHE_DIR, 'mask-preview.png'), encodePng(S, S, prev));
  return png.length;
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const summary = {};

  const nw = project(BOUNDS.north, BOUNDS.west);
  const se = project(BOUNDS.south, BOUNDS.east);
  const meta = {
    bounds: {
      minX: r1(Math.min(nw.x, se.x)),
      maxX: r1(Math.max(nw.x, se.x)),
      minZ: r1(Math.min(nw.z, se.z)),
      maxZ: r1(Math.max(nw.z, se.z)),
    },
    maskSize: MASK_SIZE,
  };
  fs.writeFileSync(path.join(OUT_DIR, 'nyc-meta.json'), JSON.stringify(meta, null, 2) + '\n');

  const mask = await buildMask(summary);
  const centroids = await buildBuildings(summary);
  await buildLga(summary);
  summary.maskPngBytes = writeMaskFiles(mask, centroids, meta);

  // Summary.
  const kb = (n) => `${(n / 1024).toFixed(0)} KB`;
  const m = summary.mask;
  const bl = summary.buildings;
  const l = summary.lga;
  log('\n=== Summary ===');
  log(`nyc-meta.json: bounds x ${meta.bounds.minX}..${meta.bounds.maxX}, z ${meta.bounds.minZ}..${meta.bounds.maxZ} (maskSize ${meta.maskSize})`);
  log(`nyc-mask.png: ${kb(summary.maskPngBytes)}; coastline ways ${m.coastWays}; seeds used ${m.seedsUsed}, rejected ${m.seedsRejected}; bottom-row seeds ${m.bottomSeeds}`);
  log(`  coverage: water ${m.waterPct}%, vegetation ${m.greenPct}%, airport ${m.airportPct}%`);
  log(`nyc-buildings.json: ${bl.written} buildings, ${(bl.bytes / 1048576).toFixed(2)} MB`);
  log(`  elements ${bl.elements}; unparseable height ${bl.badHeight}; below ${MIN_BUILDING_HEIGHT} m ${bl.belowMin}; no ring ${bl.noRing}; tiny/degenerate ${bl.tiny}; outlines dropped (building:part inside) ${bl.outlinesDropped}`);
  if (bl.thresholdRaisedOutsideManhattan) {
    log(`  size exceeded ${(BUILDINGS_TARGET_BYTES / 1048576).toFixed(0)} MB (${bl.countBeforeRaise} buildings, ${(bl.bytesBeforeRaise / 1048576).toFixed(2)} MB); raised threshold outside Manhattan to ${OUTSIDE_MANHATTAN_MIN_HEIGHT} m`);
  }
  log(`lga-airport.json: ${kb(l.bytes)}; runways ${l.runways.length}, taxiways ${l.taxiways}, aprons ${l.aprons}, terminals ${l.terminals}, tower ${l.tower ? `(${l.tower.x}, ${l.tower.z}) h=${l.tower.height}` : 'none'}`);
  for (const r of l.runways) {
    const len = Math.hypot(r.ends[0][0] - r.ends[1][0], r.ends[0][1] - r.ends[1][1]);
    log(`  runway ${r.ref || '(no ref)'}: width ${r.width} m, length ${len.toFixed(0)} m, ends [${r.ends[0]}] -> [${r.ends[1]}]`);
  }
  if (l.areaRunwaysSkipped) log(`  skipped ${l.areaRunwaysSkipped} closed-area runway way(s)`);
  log('Preview: scripts/.cache/mask-preview.png');
}

main().catch((e) => {
  console.error(`\nbuild-nyc-data failed: ${e.message}`);
  if (e.cause) console.error(`  caused by: ${e.cause.message || e.cause}`);
  process.exit(1);
});
