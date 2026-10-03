// Sky dome, lighting, fog, baked environment map and a cheap instanced cumulus layer.
// World frame: +X east, +Y up, -Z north. See docs/architecture.md.
import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { FIELD_ELEVATION_FT } from './geo.js';
import { WEATHER } from '../sim/weather.js';

const FT = 0.3048;
const SUN_ELEVATION_DEG = 38;
const SUN_AZIMUTH_DEG = 125; // true azimuth, clockwise from north (ESE)
const FOG_DENSITY = 2.2e-5;
const FOG_COLOR = 0xe4eff5; // display-referred (fog is applied after tone mapping)

const SHADOW_HALF_EXTENT = 7; // metres around the focus point
const SHADOW_MAP_SIZE = 2048;
const SUN_DISTANCE = 100;

const CLOUD_AREA = 25000; // clouds are scattered within +-25 km of the origin
const CLOUD_PERIOD = CLOUD_AREA * 2; // clusters wrap around the camera with this period
const CLOUD_DRIFT = 4; // m/s, downwind of the 297 deg true surface wind

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// Procedural cumulus textures (2 x 2 atlas on one canvas)
// ---------------------------------------------------------------------------

function makeNoise2(seed) {
  const rnd = mulberry32(seed);
  const lattice = new Float32Array(256 * 256);
  for (let i = 0; i < lattice.length; i++) lattice[i] = rnd();
  return (x, y) => {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const xf = x - xi;
    const yf = y - yi;
    const u = xf * xf * (3 - 2 * xf);
    const v = yf * yf * (3 - 2 * yf);
    const x0 = xi & 255;
    const x1 = (xi + 1) & 255;
    const y0 = (yi & 255) * 256;
    const y1 = ((yi + 1) & 255) * 256;
    const a = lattice[y0 + x0] + (lattice[y0 + x1] - lattice[y0 + x0]) * u;
    const b = lattice[y1 + x0] + (lattice[y1 + x1] - lattice[y1 + x0]) * u;
    return a + (b - a) * v;
  };
}

function fbm(noise, x, y, octaves) {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += amp * noise(x, y);
    norm += amp;
    x = x * 2.03 + 17.1;
    y = y * 2.03 + 5.3;
    amp *= 0.5;
  }
  return sum / norm;
}

function smoothstep(e0, e1, x) {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

// Blob layouts in the [-1, 1] cell square (y up). Variants:
// 0 round puffy, 1 wide flat-based mound, 2 tall tower, 3 low flat wisp.
function blobLayout(variant, rnd) {
  const blobs = [];
  if (variant === 0) {
    blobs.push([0, 0.02, 0.5]);
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + rnd() * 0.6;
      const d = 0.28 + rnd() * 0.12;
      blobs.push([Math.cos(a) * d, Math.sin(a) * d * 0.85, 0.28 + rnd() * 0.12]);
    }
  } else if (variant === 1) {
    for (let i = 0; i < 8; i++) {
      const x = -0.5 + (i / 7) * 1.0 + (rnd() - 0.5) * 0.12;
      const hump = 1 - Math.abs(x) * 1.5;
      blobs.push([x, -0.22 + hump * 0.28 * rnd(), 0.22 + hump * 0.14 + rnd() * 0.06]);
    }
    blobs.push([0, 0.05, 0.4]);
  } else if (variant === 2) {
    for (let i = 0; i < 7; i++) {
      const y = -0.3 + (i / 6) * 0.72;
      blobs.push([(rnd() - 0.5) * 0.3, y, 0.36 - (i / 6) * 0.12 + rnd() * 0.05]);
    }
    blobs.push([-0.22, -0.12, 0.26], [0.24, -0.15, 0.27]);
  } else {
    for (let i = 0; i < 7; i++) {
      blobs.push([-0.6 + (i / 6) * 1.2, -0.05 + (rnd() - 0.5) * 0.16, 0.16 + rnd() * 0.08]);
    }
  }
  return blobs;
}

function paintCell(data, atlasSize, cellCol, cellRow, cell, variant, seed) {
  const rnd = mulberry32(seed);
  const noise = makeNoise2(seed * 7 + 3);
  const blobs = blobLayout(variant, rnd);
  const flatBase = variant === 1 || variant === 2;
  const baseY = -0.4;
  const density = variant === 3 ? 0.7 : 1;
  for (let py = 0; py < cell; py++) {
    for (let px = 0; px < cell; px++) {
      const x = ((px + 0.5) / cell) * 2 - 1;
      const y = 1 - ((py + 0.5) / cell) * 2;
      // domain warp for lumpy outlines
      const wx = x + (fbm(noise, x * 2.2 + 4, y * 2.2 + 9, 3) - 0.5) * 0.4;
      const wy = y + (fbm(noise, x * 2.2 + 31, y * 2.2 + 2, 3) - 0.5) * 0.4;
      let f = 0;
      for (let i = 0; i < blobs.length; i++) {
        const b = blobs[i];
        const d = Math.hypot(wx - b[0], wy - b[1]);
        const w = Math.max(0, 1 - d / b[2]);
        f += w * w * (3 - 2 * w);
      }
      const detail = fbm(noise, x * 6 + 50, y * 6 + 12, 4);
      f += (detail - 0.5) * 0.7 * Math.min(1, f * 2);
      let a = smoothstep(0.32, 0.7, f) * density;
      if (flatBase) a *= smoothstep(baseY - 0.025, baseY + 0.03, y + (detail - 0.5) * 0.05);
      const rr = Math.hypot(x, y);
      a *= 1 - smoothstep(0.78, 0.9, rr);
      const grey = 0.82 + 0.18 * fbm(noise, x * 9 + 7, y * 9 + 21, 3);
      const o = ((cellRow * cell + py) * atlasSize + cellCol * cell + px) * 4;
      const g = Math.round(grey * 255);
      data[o] = g;
      data[o + 1] = g;
      data[o + 2] = g;
      data[o + 3] = Math.round(a * 255);
    }
  }
}

function createCloudAtlas(low) {
  const cell = low ? 256 : 512;
  const size = cell * 2;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const image = ctx.createImageData(size, size);
  for (let v = 0; v < 4; v++) {
    paintCell(image.data, size, v % 2, Math.floor(v / 2), cell, v, 101 + v * 13);
  }
  ctx.putImageData(image, 0, 0);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.NoColorSpace;
  texture.generateMipmaps = true;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.anisotropy = 2;
  return texture;
}

// ---------------------------------------------------------------------------
// Cloud layer: one instanced draw call, billboards sorted back to front on the CPU
// ---------------------------------------------------------------------------

const CLOUD_VERT = /* glsl */ `
  attribute vec4 iPos;     // xyz centre, w size (m)
  attribute vec4 iParams;  // x atlas cell, y roll, z height fraction in cluster, w opacity
  uniform vec3 uSunDir;
  varying vec2 vUv;
  varying vec2 vQ;
  varying vec2 vL;
  varying float vH;
  varying float vAlpha;
  varying float vSunView;
  #include <common>
  #include <fog_pars_vertex>
  #include <logdepthbuf_pars_vertex>
  void main() {
    vec3 centre = iPos.xyz;
    vec3 toCam = normalize(cameraPosition - centre);
    vec3 right = cross(vec3(0.0, 1.0, 0.0), toCam);
    float rl = length(right);
    right = rl > 1e-3 ? right / rl : vec3(1.0, 0.0, 0.0);
    vec3 up = cross(toCam, right);
    float c = cos(iParams.y);
    float s = sin(iParams.y);
    vec2 q = position.xy;
    vec2 qr = vec2(c * q.x - s * q.y, s * q.x + c * q.y);
    vec3 wp = centre + (right * qr.x + up * qr.y) * iPos.w;
    vec4 mvPosition = viewMatrix * vec4(wp, 1.0);
    gl_Position = projectionMatrix * mvPosition;

    float cell = iParams.x;
    float col = mod(cell, 2.0);
    float row = floor(cell * 0.5);
    vUv = vec2((col + uv.x) * 0.5, 1.0 - (row + 1.0 - uv.y) * 0.5);
    vQ = q;
    float lx = dot(uSunDir, right);
    float ly = dot(uSunDir, up);
    vL = vec2(c * lx + s * ly, -s * lx + c * ly);
    vH = iParams.z;
    float dist = length(cameraPosition - centre);
    // fade when the camera is inside / very near a puff so flying through is soft
    vAlpha = iParams.w * smoothstep(iPos.w * 0.15, iPos.w * 0.7, dist);
    vSunView = dot(-toCam, uSunDir);
    #include <logdepthbuf_vertex>
    #include <fog_vertex>
  }
`;

const CLOUD_FRAG = /* glsl */ `
  uniform sampler2D uMap;
  uniform vec3 uSunCol;
  uniform vec3 uShadeCol;
  varying vec2 vUv;
  varying vec2 vQ;
  varying vec2 vL;
  varying float vH;
  varying float vAlpha;
  varying float vSunView;
  #include <common>
  #include <fog_pars_fragment>
  #include <logdepthbuf_pars_fragment>
  void main() {
    #include <logdepthbuf_fragment>
    vec4 t = texture2D(uMap, vUv);
    if (t.a < 0.004) discard;
    float d1 = texture2D(uMap, vUv + vL * 0.028).a;
    float lit = clamp(0.58 + (t.a - d1) * 1.3 + dot(vQ, vL) * 0.9, 0.0, 1.0);
    float height = mix(0.45, 1.0, smoothstep(0.0, 0.7, vH));
    vec3 col = mix(uShadeCol, uSunCol, lit * height) * t.r;
    float forward = pow(max(vSunView, 0.0), 5.0);
    col += uSunCol * forward * (1.0 - t.a) * 0.7;
    gl_FragColor = vec4(col, t.a * vAlpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    #include <fog_fragment>
  }
`;

function createClouds(low, sunDirection) {
  const rnd = mulberry32(20260615);
  const clusterCount = low ? 30 : 42;
  const baseY = WEATHER.cloudBaseFt * FT - FIELD_ELEVATION_FT * FT; // ~1365 m
  const drift = new THREE.Vector2(Math.sin((297 + 180) * Math.PI / 180), -Math.cos((297 + 180) * Math.PI / 180));
  drift.multiplyScalar(CLOUD_DRIFT);

  const clusters = [];
  const sprites = [];
  for (let c = 0; c < clusterCount; c++) {
    let cx;
    let cz;
    do {
      cx = (rnd() * 2 - 1) * CLOUD_AREA;
      cz = (rnd() * 2 - 1) * CLOUD_AREA;
    } while (Math.hypot(cx, cz) < 900);
    const diameter = 300 + rnd() * 600;
    const count = low ? 5 + Math.floor(rnd() * 4) : 6 + Math.floor(rnd() * 7);
    const bright = 0.92 + rnd() * 0.16;
    const stretch = 0.5 + rnd() * 0.5;
    const rot = rnd() * Math.PI;
    const cluster = { x: cx, z: cz, wx: cx, wz: cz };
    clusters.push(cluster);
    const cr = Math.cos(rot);
    const sr = Math.sin(rot);
    for (let i = 0; i < count; i++) {
      const ang = rnd() * Math.PI * 2;
      const rad = diameter * 0.38 * Math.sqrt(rnd());
      const ox = Math.cos(ang) * rad;
      const oz = Math.sin(ang) * rad * stretch;
      const dx = ox * cr - oz * sr;
      const dz = ox * sr + oz * cr;
      const dome = Math.max(0, 1 - (rad / (diameter * 0.45)) ** 2);
      // lower sprites use the flat-bottomed mound, upper ones puffy / tower shapes
      const lift = dome * diameter * 0.42 * rnd();
      const upper = lift > diameter * 0.12;
      let cell;
      if (!upper) cell = rnd() < 0.8 ? 1 : 3;
      else cell = rnd() < 0.65 ? 0 : 2;
      const size = diameter * (upper ? 0.5 + rnd() * 0.35 : 0.55 + rnd() * 0.4);
      // flat-bottomed cells have their base at -0.2 * size below the centre
      const y = baseY + (cell === 1 || cell === 2 ? size * 0.2 : size * 0.1) + lift;
      sprites.push({
        cluster,
        ox: dx,
        oz: dz,
        y,
        size,
        cell,
        roll: (rnd() - 0.5) * 0.3,
        h: Math.min(1, lift / (diameter * 0.4)),
        alpha: (0.82 + rnd() * 0.18) * Math.min(1, bright),
      });
    }
  }

  const n = sprites.length;
  const quad = new THREE.PlaneGeometry(1, 1);
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.index = quad.index;
  geometry.setAttribute('position', quad.getAttribute('position'));
  geometry.setAttribute('uv', quad.getAttribute('uv'));
  const posArray = new Float32Array(n * 4);
  const paramArray = new Float32Array(n * 4);
  const posAttr = new THREE.InstancedBufferAttribute(posArray, 4);
  const paramAttr = new THREE.InstancedBufferAttribute(paramArray, 4);
  posAttr.setUsage(THREE.DynamicDrawUsage);
  paramAttr.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('iPos', posAttr);
  geometry.setAttribute('iParams', paramAttr);
  geometry.instanceCount = n;

  const atlas = createCloudAtlas(low);
  const material = new THREE.ShaderMaterial({
    uniforms: THREE.UniformsUtils.merge([
      THREE.UniformsLib.fog,
      {
        uMap: { value: atlas },
        uSunDir: { value: sunDirection },
        uSunCol: { value: new THREE.Color(1.75, 1.66, 1.5) },
        uShadeCol: { value: new THREE.Color(0.52, 0.62, 0.8) },
      },
    ]),
    vertexShader: CLOUD_VERT,
    fragmentShader: CLOUD_FRAG,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    fog: true,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 10;
  mesh.name = 'clouds';

  const order = new Int32Array(n);
  const keys = new Float32Array(n);
  const px = new Float32Array(n);
  const pz = new Float32Array(n);
  const lastCam = new THREE.Vector3(1e9, 1e9, 1e9);
  let lastSort = -1e9;

  function resort(camera, t) {
    const cam = camera.position;
    for (const cl of clusters) {
      const x = cl.x + drift.x * t;
      const z = cl.z + drift.y * t;
      cl.wx = x - CLOUD_PERIOD * Math.round((x - cam.x) / CLOUD_PERIOD);
      cl.wz = z - CLOUD_PERIOD * Math.round((z - cam.z) / CLOUD_PERIOD);
    }
    for (let i = 0; i < n; i++) {
      const s = sprites[i];
      px[i] = s.cluster.wx + s.ox;
      pz[i] = s.cluster.wz + s.oz;
      const dx = px[i] - cam.x;
      const dy = s.y - cam.y;
      const dz = pz[i] - cam.z;
      keys[i] = dx * dx + dy * dy + dz * dz;
      order[i] = i;
    }
    const sorted = Array.from(order).sort((a, b) => keys[b] - keys[a]); // far to near
    for (let k = 0; k < n; k++) {
      const i = sorted[k];
      const s = sprites[i];
      posArray[k * 4] = px[i];
      posArray[k * 4 + 1] = s.y;
      posArray[k * 4 + 2] = pz[i];
      posArray[k * 4 + 3] = s.size;
      paramArray[k * 4] = s.cell;
      paramArray[k * 4 + 1] = s.roll;
      paramArray[k * 4 + 2] = s.h;
      paramArray[k * 4 + 3] = s.alpha;
    }
    posAttr.needsUpdate = true;
    paramAttr.needsUpdate = true;
  }

  function update(camera, t) {
    if (t - lastSort > 0.25 || camera.position.distanceToSquared(lastCam) > 9) {
      resort(camera, t);
      lastSort = t;
      lastCam.copy(camera.position);
    }
  }

  return { mesh, update };
}

// ---------------------------------------------------------------------------
// Sky
// ---------------------------------------------------------------------------

function applySkyUniforms(sky) {
  const u = sky.material.uniforms;
  u.turbidity.value = 5.5;
  u.rayleigh.value = 1.5;
  u.mieCoefficient.value = 0.006;
  u.mieDirectionalG.value = 0.82;
  u.cloudCoverage.value = 0; // the built-in procedural clouds are replaced by our sprites
}

export function createSky(renderer, scene, { quality = 'high' } = {}) {
  const high = quality === 'high';
  const el = THREE.MathUtils.degToRad(SUN_ELEVATION_DEG);
  const az = THREE.MathUtils.degToRad(SUN_AZIMUTH_DEG);
  const sunDirection = new THREE.Vector3(Math.cos(el) * Math.sin(az), Math.sin(el), -Math.cos(el) * Math.cos(az)).normalize();

  // Visible dome, centred on the camera each update.
  const dome = new Sky();
  dome.scale.setScalar(450000);
  dome.frustumCulled = false;
  dome.renderOrder = -1000;
  dome.name = 'sky-dome';
  applySkyUniforms(dome);
  dome.material.uniforms.sunPosition.value.copy(sunDirection);
  scene.add(dome);

  // Environment map: the same sky without the sun disc, over a dim ground hemisphere.
  const envScene = new THREE.Scene();
  const envSky = new Sky();
  envSky.scale.setScalar(450000);
  applySkyUniforms(envSky);
  envSky.material.uniforms.sunPosition.value.copy(sunDirection);
  envSky.material.uniforms.showSunDisc.value = 0;
  envScene.add(envSky);
  // Lower hemisphere: hazy at the horizon, fading to a dim ground tone just below it.
  const groundGeo = new THREE.SphereGeometry(1000, 24, 12, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2);
  const gp = groundGeo.getAttribute('position');
  const gc = new Float32Array(gp.count * 3);
  const haze = new THREE.Color(1.5, 1.55, 1.6);
  const dirt = new THREE.Color(0.16, 0.15, 0.13);
  const tmp = new THREE.Color();
  for (let i = 0; i < gp.count; i++) {
    const below = Math.asin(THREE.MathUtils.clamp(-gp.getY(i) / 1000, 0, 1)); // radians below the horizon
    tmp.copy(haze).lerp(dirt, smoothstep(0.0, 0.2, below));
    gc[i * 3] = tmp.r;
    gc[i * 3 + 1] = tmp.g;
    gc[i * 3 + 2] = tmp.b;
  }
  groundGeo.setAttribute('color', new THREE.BufferAttribute(gc, 3));
  const groundMat = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, fog: false, toneMapped: false });
  envScene.add(new THREE.Mesh(groundGeo, groundMat));
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envTarget = pmrem.fromScene(envScene, 0, 1, 100000, { size: high ? 256 : 128 });
  scene.environment = envTarget.texture;
  scene.environmentIntensity = 0.7;
  pmrem.dispose();
  envSky.material.dispose();
  envSky.geometry.dispose();
  groundGeo.dispose();
  groundMat.dispose();

  // Lights.
  const sunLight = new THREE.DirectionalLight(0xffe8c8, 8.5);
  sunLight.name = 'sun';
  sunLight.position.copy(sunDirection).multiplyScalar(SUN_DISTANCE);
  scene.add(sunLight);
  scene.add(sunLight.target);

  const hemi = new THREE.HemisphereLight(0x9cc3ee, 0x6b6558, 0.1);
  hemi.name = 'hemisphere';
  scene.add(hemi);

  if (high) {
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    sunLight.castShadow = true;
    const sh = sunLight.shadow;
    sh.mapSize.set(SHADOW_MAP_SIZE, SHADOW_MAP_SIZE);
    const cam = sh.camera;
    cam.left = -SHADOW_HALF_EXTENT;
    cam.right = SHADOW_HALF_EXTENT;
    cam.top = SHADOW_HALF_EXTENT;
    cam.bottom = -SHADOW_HALF_EXTENT;
    cam.near = SUN_DISTANCE - 40;
    cam.far = SUN_DISTANCE + 40;
    cam.updateProjectionMatrix();
    sh.bias = -0.0004;
    sh.normalBias = 0.02;
  }

  // Fog: colour matches the horizon haze as displayed.
  scene.fog = new THREE.FogExp2(FOG_COLOR, FOG_DENSITY);

  const clouds = createClouds(!high, sunDirection);
  scene.add(clouds.mesh);

  // Shadow texel snapping basis (light space).
  const lz = sunDirection.clone();
  const lx = new THREE.Vector3(0, 1, 0).cross(lz).normalize();
  const ly = new THREE.Vector3().crossVectors(lz, lx);
  const texel = (SHADOW_HALF_EXTENT * 2) / SHADOW_MAP_SIZE;
  const snapped = new THREE.Vector3();

  function update(camera, timeSec = 0, focusPosition = camera.position) {
    dome.position.copy(camera.position);
    const f = focusPosition;
    const sx = Math.round(f.dot(lx) / texel) * texel;
    const sy = Math.round(f.dot(ly) / texel) * texel;
    const sz = f.dot(lz);
    snapped.set(0, 0, 0).addScaledVector(lx, sx).addScaledVector(ly, sy).addScaledVector(lz, sz);
    sunLight.target.position.copy(snapped);
    sunLight.position.copy(snapped).addScaledVector(lz, SUN_DISTANCE);
    sunLight.target.updateMatrixWorld();
    clouds.update(camera, timeSec);
  }

  return { sunDirection, sunLight, update };
}
