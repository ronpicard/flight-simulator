// Static mesh merging: bakes every plain Mesh under a root into a few large meshes, one per
// material + render state + attribute layout + spatial cell, to cut draw calls.
import * as THREE from 'three';

const STANDARD = new Set(['position', 'normal', 'uv']);
const NO_OP_BEFORE_RENDER = THREE.Mesh.prototype.onBeforeRender;

const _v = new THREE.Vector3();
const _n = new THREE.Vector3();

/** Names and item sizes of the attributes beyond position/normal/uv, or null when one cannot be copied. */
function extraLayout(geometry) {
  const parts = [];
  for (const name of Object.keys(geometry.attributes).sort()) {
    if (STANDARD.has(name)) continue;
    const attr = geometry.attributes[name];
    if (attr.isInterleavedBufferAttribute) return null;
    parts.push(`${name}:${attr.itemSize}`);
  }
  return parts.join(',');
}

function isMergeable(mesh) {
  if (!mesh.isMesh || mesh.isInstancedMesh || mesh.isSkinnedMesh || mesh.isBatchedMesh) return false;
  if (mesh.userData.noMerge || mesh.onBeforeRender !== NO_OP_BEFORE_RENDER) return false;
  const g = mesh.geometry;
  if (!g?.attributes.position || g.attributes.position.isInterleavedBufferAttribute) return false;
  if (Object.keys(g.morphAttributes).length) return false;
  if (g.drawRange.start !== 0 || g.drawRange.count !== Infinity) return false;
  if (extraLayout(g) === null) return false;
  const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  if (Array.isArray(mesh.material) && !g.groups.length) return false;
  // Transparent meshes are sorted per object; merging them would change the draw order.
  return mats.every((m) => m && !m.transparent);
}

const MAP_SLOTS = ['map', 'alphaMap', 'aoMap', 'bumpMap', 'displacementMap', 'emissiveMap', 'envMap', 'lightMap', 'metalnessMap', 'normalMap', 'roughnessMap'];

/** A MeshStandardMaterial that differs from its peers only by colour can share one vertex-coloured material. */
function isPlainColour(m) {
  return (
    m.type === 'MeshStandardMaterial' &&
    !m.vertexColors &&
    !m.transparent &&
    m.opacity === 1 &&
    m.alphaTest === 0 &&
    m.emissive.getHex() === 0 &&
    MAP_SLOTS.every((slot) => !m[slot])
  );
}

const colourParams = (m) =>
  [m.roughness, m.metalness, m.side, m.flatShading, m.envMapIntensity, m.polygonOffset, m.polygonOffsetFactor, m.polygonOffsetUnits, m.depthTest, m.depthWrite, m.fog, m.toneMapped, m.dithering, m.shadowSide].join('|');

class Bucket {
  constructor(material, proto, extras, baked) {
    this.material = material;
    this.baked = baked; // true when each vertex carries its source material's colour
    this.proto = proto; // first source mesh; every source in a bucket shares its render state
    this.extras = extras; // Map name -> { itemSize, data: number[] }
    this.pos = [];
    this.nor = [];
    this.col = [];
    this.uv = [];
    this.idx = [];
    this.count = 0;
    this.remap = new Map();
  }

  vertex(src, i, tp, tn, colour) {
    let id = this.remap.get(i);
    if (id !== undefined) return id;
    id = this.count++;
    this.remap.set(i, id);
    this.pos.push(tp[i * 3], tp[i * 3 + 1], tp[i * 3 + 2]);
    this.nor.push(tn[i * 3], tn[i * 3 + 1], tn[i * 3 + 2]);
    const uv = src.attributes.uv;
    if (uv) this.uv.push(uv.getX(i), uv.getY(i));
    else this.uv.push(0, 0);
    if (this.baked) this.col.push(colour.r, colour.g, colour.b);
    for (const [name, e] of this.extras) {
      const a = src.attributes[name];
      for (let c = 0; c < e.itemSize; c++) e.data.push(a.array[i * e.itemSize + c]);
    }
    return id;
  }

  toGeometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    if (this.baked) g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    for (const [name, e] of this.extras) g.setAttribute(name, new THREE.Float32BufferAttribute(e.data, e.itemSize));
    g.setIndex(this.count > 65535 ? new THREE.Uint32BufferAttribute(this.idx, 1) : new THREE.Uint16BufferAttribute(this.idx, 1));
    g.computeBoundingSphere();
    g.computeBoundingBox();
    return g;
  }
}

function collect(root, keep) {
  const meshes = [];
  const walk = (obj) => {
    for (const child of obj.children) {
      if (!child.visible || child.userData.noMerge || keep?.(child)) continue;
      if (child.isMesh && isMergeable(child)) meshes.push(child);
      else walk(child);
    }
  };
  walk(root);
  return meshes;
}

/** Geometries and materials referenced by anything still under `root`. */
function referenced(root) {
  const geos = new Set();
  const mats = new Set();
  root.traverse((o) => {
    if (o.geometry) geos.add(o.geometry);
    if (o.material) for (const m of Array.isArray(o.material) ? o.material : [o.material]) mats.add(m);
  });
  return { geos, mats };
}

/**
 * Merges the static meshes under `root` in place. Each merged mesh is added directly to `root`
 * with the source transforms (relative to `root`) baked in. Left untouched: invisible subtrees,
 * `userData.noMerge` objects, `keep(object)` subtrees, instanced and skinned meshes, sprites,
 * transparent meshes and meshes with an `onBeforeRender` hook. Buckets split by material,
 * renderOrder, castShadow/receiveShadow/frustumCulled, extra attributes and a `cellSize` grid
 * (by triangle centroid; a small unit such as an airliner stays whole in one cell) so frustum
 * culling still works. `bakeColours` additionally folds plain-colour MeshStandardMaterials that
 * differ only by colour into one vertex-coloured material. Source geometries nobody references
 * any more are disposed, except those flagged `userData.shared`.
 *
 * @param {THREE.Object3D} root
 * @param {{ cellSize?: number, keep?: (o: THREE.Object3D) => boolean, name?: string, bakeColours?: boolean }} [options]
 * @returns {{ sources: number, merged: number }}
 */
export function mergeStaticMeshes(root, { cellSize = 1000, keep = null, name = 'merged', bakeColours = false } = {}) {
  root.updateMatrixWorld(true);
  const meshes = collect(root, keep);
  if (!meshes.length) return { sources: 0, merged: 0 };
  const inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
  // Root-space bounds of every source mesh and of the unit (direct child of root) it belongs to.
  // A small unit (an airliner, a jet bridge) goes into a single cell chosen by its centre so it
  // never straddles a cell edge; large units (pavement, terminals) are split by triangle centroid.
  const box = new THREE.Box3();
  const tmp = new THREE.Box3();
  const unitBox = new Map();
  const unitOf = (mesh) => {
    let o = mesh;
    while (o.parent !== root) o = o.parent;
    return o;
  };
  for (const m of meshes) {
    if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
    tmp.copy(m.geometry.boundingBox).applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, m.matrixWorld));
    box.union(tmp);
    const u = unitOf(m);
    if (!unitBox.has(u)) unitBox.set(u, new THREE.Box3());
    unitBox.get(u).union(tmp);
  }
  const ox = box.min.x;
  const oz = box.min.z;
  const cellOf = (x, z) => `${Math.floor((x - ox) / cellSize)},${Math.floor((z - oz) / cellSize)}`;
  // Small units get their own grid anchored at the corner of their centres' bounds, so a cluster
  // such as a row of parked airliners lands in one cell instead of straddling an edge.
  const small = [...unitBox].filter(([, b]) => Math.max(b.max.x - b.min.x, b.max.z - b.min.z) <= cellSize / 2);
  const centres = new Map(small.map(([u, b]) => [u, b.getCenter(new THREE.Vector3())]));
  const sx = Math.min(...[...centres.values()].map((c) => c.x));
  const sz = Math.min(...[...centres.values()].map((c) => c.z));
  const unitCell = new Map([...centres].map(([u, c]) => [u, `s${Math.floor((c.x - sx) / cellSize)},${Math.floor((c.z - sz) / cellSize)}`]));

  const buckets = new Map();
  const proxies = new Map();
  const bucketFor = (srcMaterial, baked, mesh, extrasKey, src, cell) => {
    // With bakeColours, plain-colour standard materials that differ only by colour share one
    // vertex-coloured material (the colour moves into the vertices; shading is unchanged).
    let material = srcMaterial;
    if (baked) {
      const pk = colourParams(srcMaterial);
      if (!proxies.has(pk)) {
        const { roughness, metalness, side, flatShading, envMapIntensity, polygonOffset, polygonOffsetFactor, polygonOffsetUnits, depthTest, depthWrite, fog, toneMapped, dithering, shadowSide } = srcMaterial;
        proxies.set(pk, new THREE.MeshStandardMaterial({ vertexColors: true, roughness, metalness, side, flatShading, envMapIntensity, polygonOffset, polygonOffsetFactor, polygonOffsetUnits, depthTest, depthWrite, fog, toneMapped, dithering, shadowSide }));
      }
      material = proxies.get(pk);
    }
    const state = [mesh.renderOrder, mesh.castShadow, mesh.receiveShadow, mesh.frustumCulled].join(',');
    const key = `${material.uuid}|${baked ? 'c' : ''}|${state}|${extrasKey}|${cell}`;
    let b = buckets.get(key);
    if (!b) {
      const extras = new Map();
      for (const n of Object.keys(src.attributes)) {
        if (!STANDARD.has(n)) extras.set(n, { itemSize: src.attributes[n].itemSize, data: [] });
      }
      b = new Bucket(material, mesh, extras, baked);
      buckets.set(key, b);
    }
    return b;
  };

  const sourceGeos = new Set();
  const m4 = new THREE.Matrix4();
  const nm = new THREE.Matrix3();
  for (const mesh of meshes) {
    const src = mesh.geometry;
    sourceGeos.add(src);
    if (!src.attributes.normal) src.computeVertexNormals();
    const extrasKey = extraLayout(src);
    const fixedCell = unitCell.get(unitOf(mesh));
    m4.multiplyMatrices(inv, mesh.matrixWorld);
    nm.getNormalMatrix(m4);
    const flip = m4.determinant() < 0;
    const pos = src.attributes.position;
    const nor = src.attributes.normal;
    const tp = new Float32Array(pos.count * 3);
    const tn = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) {
      _v.fromBufferAttribute(pos, i).applyMatrix4(m4);
      _n.fromBufferAttribute(nor, i).applyNormalMatrix(nm);
      tp[i * 3] = _v.x;
      tp[i * 3 + 1] = _v.y;
      tp[i * 3 + 2] = _v.z;
      tn[i * 3] = _n.x;
      tn[i * 3 + 1] = _n.y;
      tn[i * 3 + 2] = _n.z;
    }
    const index = src.index;
    const total = index ? index.count : pos.count;
    const ranges = Array.isArray(mesh.material)
      ? src.groups.map((g) => ({ material: mesh.material[g.materialIndex], start: g.start, count: Math.min(g.count, total - g.start) }))
      : [{ material: mesh.material, start: 0, count: total }];
    for (const r of ranges) {
      const baked = bakeColours && extrasKey === '' && isPlainColour(r.material);
      const colour = baked ? r.material.color : null;
      const touched = new Set();
      for (let t = r.start; t + 2 < r.start + r.count; t += 3) {
        const a = index ? index.getX(t) : t;
        const b = index ? index.getX(t + 1) : t + 1;
        const c = index ? index.getX(t + 2) : t + 2;
        const cx = (tp[a * 3] + tp[b * 3] + tp[c * 3]) / 3;
        const cz = (tp[a * 3 + 2] + tp[b * 3 + 2] + tp[c * 3 + 2]) / 3;
        const cell = fixedCell ?? cellOf(cx, cz);
        const bucket = bucketFor(r.material, baked, mesh, extrasKey, src, cell);
        if (!touched.has(bucket)) {
          touched.add(bucket);
          bucket.remap.clear();
        }
        const ia = bucket.vertex(src, a, tp, tn, colour);
        const ib = bucket.vertex(src, b, tp, tn, colour);
        const ic = bucket.vertex(src, c, tp, tn, colour);
        if (flip) bucket.idx.push(ia, ic, ib);
        else bucket.idx.push(ia, ib, ic);
      }
    }
  }

  // Remove the sources, then prune groups they leave empty.
  for (const mesh of meshes) {
    let parent = mesh.parent;
    parent.remove(mesh);
    while (parent !== root && parent.children.length === 0 && !Object.keys(parent.userData).length) {
      const up = parent.parent;
      up.remove(parent);
      parent = up;
    }
  }
  let n = 0;
  for (const b of buckets.values()) {
    if (!b.idx.length) continue;
    const mesh = new THREE.Mesh(b.toGeometry(), b.material);
    const s = b.proto;
    mesh.name = `${name}-${n++}`;
    mesh.renderOrder = s.renderOrder;
    mesh.castShadow = s.castShadow;
    mesh.receiveShadow = s.receiveShadow;
    mesh.frustumCulled = s.frustumCulled;
    mesh.matrixAutoUpdate = false;
    root.add(mesh);
  }
  const still = referenced(root);
  for (const g of sourceGeos) if (!still.geos.has(g) && !g.userData.shared) g.dispose();
  return { sources: meshes.length, merged: n };
}

/** Disposes the geometries and materials among `candidates` that nothing under `root` references. */
export function disposeUnused(root, candidates) {
  const still = referenced(root);
  for (const c of candidates) {
    if (!c || c.userData?.shared) continue;
    if (c.isMaterial && !still.mats.has(c)) c.dispose();
    else if (c.isBufferGeometry && !still.geos.has(c)) c.dispose();
  }
}
