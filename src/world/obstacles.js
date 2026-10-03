// Obstacle lookup for crash checks: a spatial hash of solid shapes (building footprints
// extruded between two heights). Pure data, no three.js dependency.
// World frame: +X east, +Y up, metres, ground at y = 0 (see docs/architecture.md).

const MAX_SPAN = 3000; // footprints wider than this (m) are ignored rather than filling thousands of cells
const CELL_OFFSET = 32768;
const CELL_STRIDE = 65536;

const RING = 0;
const BOX = 1;
const CYL = 2;

function finite(...values) {
  for (const v of values) if (!Number.isFinite(v)) return false;
  return true;
}

/**
 * Spatial hash of solid obstacles (building footprints extruded between two heights), for crash checks.
 */
export function createObstacles({ cellSize = 50 } = {}) {
  const obstacles = []; // each stored once; grid cells hold indices into this array
  const grid = new Map(); // integer cell key -> number[] of obstacle indices
  const inv = 1 / cellSize;

  const cellKey = (ix, iz) => (ix + CELL_OFFSET) * CELL_STRIDE + (iz + CELL_OFFSET);

  function register(ob) {
    if (ob.maxX - ob.minX > MAX_SPAN || ob.maxZ - ob.minZ > MAX_SPAN) return;
    const index = obstacles.length;
    obstacles.push(ob);
    const ix0 = Math.floor(ob.minX * inv);
    const ix1 = Math.floor(ob.maxX * inv);
    const iz0 = Math.floor(ob.minZ * inv);
    const iz1 = Math.floor(ob.maxZ * inv);
    for (let ix = ix0; ix <= ix1; ix++) {
      for (let iz = iz0; iz <= iz1; iz++) {
        const key = cellKey(ix, iz);
        const list = grid.get(key);
        if (list) list.push(index);
        else grid.set(key, [index]);
      }
    }
  }

  return {
    addRing(xs, zs, y0, y1) {
      if (!xs || !zs || !(y1 > y0) || !finite(y0, y1)) return;
      const n = xs.length;
      if (n < 3 || zs.length !== n) return;
      let minX = Infinity;
      let maxX = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (let i = 0; i < n; i++) {
        const x = xs[i];
        const z = zs[i];
        if (!finite(x, z)) return;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
      }
      register({
        type: RING, y0, y1, minX, maxX, minZ, maxZ,
        xs: Float32Array.from(xs), zs: Float32Array.from(zs),
      });
    },

    addBox(cx, cz, w, d, angle, y0, y1) {
      if (!finite(cx, cz, w, d, angle, y0, y1) || !(w > 0) || !(d > 0) || !(y1 > y0)) return;
      const c = Math.cos(angle);
      const s = Math.sin(angle);
      const ex = Math.abs(c) * w / 2 + Math.abs(s) * d / 2;
      const ez = Math.abs(s) * w / 2 + Math.abs(c) * d / 2;
      register({
        type: BOX, y0, y1, minX: cx - ex, maxX: cx + ex, minZ: cz - ez, maxZ: cz + ez,
        cx, cz, hw: w / 2, hd: d / 2, c, s,
      });
    },

    addCylinder(cx, cz, radius, y0, y1) {
      if (!finite(cx, cz, radius, y0, y1) || !(radius > 0) || !(y1 > y0)) return;
      register({
        type: CYL, y0, y1, minX: cx - radius, maxX: cx + radius, minZ: cz - radius, maxZ: cz + radius,
        cx, cz, r2: radius * radius,
      });
    },

    hit(x, y, z) {
      const list = grid.get(cellKey(Math.floor(x * inv), Math.floor(z * inv)));
      if (list === undefined) return false;
      for (let k = 0; k < list.length; k++) {
        const ob = obstacles[list[k]];
        if (y < ob.y0 || y > ob.y1) continue;
        if (x < ob.minX || x > ob.maxX || z < ob.minZ || z > ob.maxZ) continue;
        if (ob.type === RING) {
          const xs = ob.xs;
          const zs = ob.zs;
          let inside = false;
          for (let i = 0, j = xs.length - 1; i < xs.length; j = i++) {
            const zi = zs[i];
            const zj = zs[j];
            if ((zi > z) !== (zj > z) && x < ((xs[j] - xs[i]) * (z - zi)) / (zj - zi) + xs[i]) {
              inside = !inside;
            }
          }
          if (inside) return true;
        } else if (ob.type === BOX) {
          const dx = x - ob.cx;
          const dz = z - ob.cz;
          const lx = dx * ob.c - dz * ob.s;
          const lz = dx * ob.s + dz * ob.c;
          if (Math.abs(lx) <= ob.hw && Math.abs(lz) <= ob.hd) return true;
        } else {
          const dx = x - ob.cx;
          const dz = z - ob.cz;
          if (dx * dx + dz * dz <= ob.r2) return true;
        }
      }
      return false;
    },

    get count() {
      return obstacles.length;
    },
  };
}
