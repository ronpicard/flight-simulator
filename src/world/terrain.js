// Ground and water: one big plane shaded procedurally from the land/water/park mask.
// World frame: +X east, +Y up, -Z north; the ground and water surface are the plane y = 0.
import * as THREE from 'three';

const PLANE_SIZE = 160000;
const PLANE_SEGMENTS = 24;

// Depth push-back for the ground when the logarithmic depth buffer is on (polygonOffset has no
// effect on gl_FragDepth). Roughly 0.7 cm at 300 m and 7 cm at 3 km, so runway meshes at
// y = 0.03..0.06 always win.
const GROUND_DEPTH_BIAS = '2.0e-6';

function readMaskPixels(maskImage) {
  const width = maskImage.naturalWidth || maskImage.width;
  const height = maskImage.naturalHeight || maskImage.height;
  if (!(width > 0 && height > 0)) {
    throw new Error('createTerrain: mask image has no pixels (is it loaded?)');
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('createTerrain: 2D canvas context unavailable');
  ctx.drawImage(maskImage, 0, 0);
  return { width, height, data: ctx.getImageData(0, 0, width, height).data };
}

function validateBounds(meta) {
  const b = meta && meta.bounds;
  if (!b || ![b.minX, b.maxX, b.minZ, b.maxZ].every(Number.isFinite) || !(b.maxX > b.minX) || !(b.maxZ > b.minZ)) {
    throw new Error(`createTerrain: invalid meta.bounds ${JSON.stringify(b)}`);
  }
  return b;
}

const TERRAIN_FUNCS = /* glsl */ `
  uniform sampler2D uMask;
  uniform vec4 uBounds;   // minX, minZ, 1/sizeX, 1/sizeZ
  uniform vec2 uMaxBound; // maxX, maxZ
  uniform float uTime;
  varying vec3 vWorldPos;

  const float TAU = 6.28318530718;

  vec3 srgb(vec3 c) { return pow(c, vec3(2.2)); }

  float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }

  float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float a = hash12(i);
    float b = hash12(i + vec2(1.0, 0.0));
    float c = hash12(i + vec2(0.0, 1.0));
    float d = hash12(i + vec2(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  }

  // value noise with analytic gradient: (value, d/dx, d/dy)
  vec3 vnoised(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    vec2 du = 6.0 * f * (1.0 - f);
    float a = hash12(i);
    float b = hash12(i + vec2(1.0, 0.0));
    float c = hash12(i + vec2(0.0, 1.0));
    float d = hash12(i + vec2(1.0, 1.0));
    float v = a + (b - a) * u.x + (c - a) * u.y + (a - b - c + d) * u.x * u.y;
    vec2 g = du * (vec2(b - a, c - a) + (a - b - c + d) * u.yx);
    return vec3(v, g);
  }

  // ---- water ----------------------------------------------------------------------------

  vec2 waveTerm(vec2 p, vec2 dir, float wl, float slope, float t, float px) {
    float speed = sqrt(9.81 * TAU / wl) / TAU;
    float ph = TAU * fract(dot(dir, p) / wl + t * speed);
    float att = 1.0 - smoothstep(wl * 0.1, wl * 0.35, px);
    return dir * (slope * att * cos(ph));
  }

  vec2 rippleTerm(vec2 p, mat2 r, float cell, float amp, vec2 vel, float t, float px) {
    vec3 n = vnoised(r * p / cell + vel * t);
    float att = 1.0 - smoothstep(cell * 0.12, cell * 0.45, px);
    return (n.yz * r) * (amp * att / cell);
  }

  // surface slope (dh/dx, dh/dz) of the harbour chop; wind from 297 deg true, waves run toward ESE
  vec2 waterSlope(vec2 p, float px, float t) {
    // domain warp breaks up the regularity of the sine sum
    vec2 pw = p + (vec2(vnoise(p / 110.0), vnoise(p / 110.0 + 37.0)) - 0.5) * 40.0;
    vec2 s = vec2(0.0);
    s += waveTerm(pw, vec2(0.891, 0.454), 90.0, 0.009, t, px);
    s += waveTerm(pw, vec2(0.643, 0.766), 47.0, 0.012, t, px);
    s += waveTerm(pw, vec2(0.985, -0.174), 23.0, 0.014, t, px);
    s += waveTerm(pw, vec2(0.423, 0.906), 12.7, 0.017, t, px);
  #ifndef TERRAIN_LOW
    s += waveTerm(pw, vec2(0.966, 0.259), 6.7, 0.018, t, px);
    s += waveTerm(pw, vec2(0.174, 0.985), 3.9, 0.015, t, px);
    s += rippleTerm(p, mat2(0.8, -0.6, 0.6, 0.8), 6.3, 0.08, vec2(0.30, 0.16), t, px);
    s += rippleTerm(p, mat2(0.6, 0.8, -0.8, 0.6), 2.1, 0.06, vec2(-0.45, 0.25), t, px);
    s += rippleTerm(p, mat2(0.96, 0.28, -0.28, 0.96), 0.8, 0.04, vec2(0.2, -0.5), t, px);
  #else
    s += rippleTerm(p, mat2(0.8, -0.6, 0.6, 0.8), 4.0, 0.14, vec2(0.30, 0.16), t, px);
  #endif
    return s;
  }

  // ---- land -----------------------------------------------------------------------------

  vec3 urbanColor(vec2 p, float px, float manh) { // manh is exactly 0.0 or 1.0
    float ang = mix(0.0873, 0.5061, manh); // 5 deg elsewhere, 29 deg in Manhattan
    float ca = cos(ang);
    float sa = sin(ang);
    vec2 across = vec2(ca, sa);   // perpendicular to the avenues
    vec2 along = vec2(sa, -ca);   // avenue direction (north rotated toward east)
    vec2 q = vec2(dot(p, across), dot(p, along));
    vec2 per = mix(vec2(170.0, 95.0), vec2(240.0, 80.0), manh);
    float hwA = mix(8.5, 10.5, manh);
    float hwS = mix(8.0, 8.5, manh);

    vec2 cell = floor(q / per);
    vec2 f = q - (cell + 0.5) * per;
    vec2 dEdge = per * 0.5 - abs(f);
    float aa = px * 0.8 + 0.001;
    float block = smoothstep(hwA - aa, hwA + aa, dEdge.x) * smoothstep(hwS - aa, hwS + aa, dEdge.y);

    float hb = hash12(cell + 11.3);
    vec3 roof;
    if (hb < 0.30) roof = srgb(vec3(0.27, 0.27, 0.28));
    else if (hb < 0.58) roof = srgb(vec3(0.40, 0.40, 0.39));
    else if (hb < 0.75) roof = srgb(vec3(0.47, 0.45, 0.41));
    else if (hb < 0.85) roof = srgb(vec3(0.42, 0.38, 0.36));
    else if (hb < 0.95) roof = srgb(vec3(0.56, 0.56, 0.54));
    else roof = srgb(vec3(0.37, 0.39, 0.37));

    float fineFade = 1.0 - smoothstep(2.0, 10.0, px);
  #ifndef TERRAIN_LOW
    vec2 lotSize = vec2(24.0, 21.0);
    vec2 lc = floor(q / lotSize);
    float hl = hash12(lc + hb * 97.0);
    roof *= mix(1.0, 0.8 + 0.4 * hl, fineFade);
    vec2 lf = abs(fract(q / lotSize) - 0.5) * lotSize;
    float lotGap = 1.0 - smoothstep(11.2 - aa, 11.9 + aa, min(lf.x, lf.y));
    roof *= 1.0 - 0.28 * lotGap * fineFade;
    roof *= 1.0 + (vnoise(q / 2.8) - 0.5) * 0.18 * fineFade;
    roof *= 1.0 + (vnoise(q / 11.0 + 4.0) - 0.5) * 0.35 * (1.0 - smoothstep(6.0, 22.0, px));

    float greenZone = smoothstep(0.3, 0.7, vnoise(p / 90.0 + 3.0));
    float treeFade = 1.0 - smoothstep(3.0, 12.0, px);
    float nearStreet = 1.0 - smoothstep(0.0, 6.0, min(dEdge.x - hwA, dEdge.y - hwS));
    float treeIn = smoothstep(0.76, 0.82, vnoise(p / 3.4 + 7.0)) * greenZone;
    float treeSt = smoothstep(0.62, 0.7, vnoise(p / 2.6 + 19.0)) * nearStreet * 0.85;
    vec3 treeCol = srgb(vec3(0.13, 0.21, 0.10)) * (0.8 + 0.5 * vnoise(p / 1.7));
    roof = mix(roof, treeCol, clamp(treeIn + treeSt * block, 0.0, 0.7) * treeFade);
    roof = mix(roof, treeCol, 0.05 * (1.0 - treeFade));
  #endif

    vec3 asphalt = srgb(vec3(0.17, 0.17, 0.18)) * (0.85 + 0.3 * vnoise(p / 1.6));
    vec3 detail = mix(asphalt, roof, block);

    float streetFrac = 1.0 - (1.0 - 2.0 * hwA / per.x) * (1.0 - 2.0 * hwS / per.y);
    vec3 meanRoof = srgb(vec3(0.41, 0.40, 0.38));
    vec3 meanCol = mix(meanRoof, srgb(vec3(0.17, 0.17, 0.18)), streetFrac);
    float gridFade = smoothstep(per.y * 0.1, per.y * 0.65, px);
    vec3 col = mix(detail, meanCol, gridFade);

    // multi-scale colour variation so the city never looks tiled
    float n1 = vnoise(p / 1400.0 + 5.0);
    float n2 = vnoise(p / 380.0 + 13.0);
    float n3 = vnoise(p / 95.0 + 29.0);
    float n4 = vnoise(p / 160.0 + 61.0);
    col *= 0.78 + 0.22 * n1 + 0.2 * n2 + 0.12 * n4 + 0.08 * n3 * (1.0 - gridFade);
    col = mix(col, col * vec3(1.08, 1.0, 0.9), n2 * 0.6);
    float districtGreen = smoothstep(0.55, 0.85, vnoise(p / 700.0 + 41.0));
    col = mix(col, srgb(vec3(0.30, 0.34, 0.26)), districtGreen * 0.12);
    return col;
  }

  vec3 parkColor(vec2 p, float px) {
    float n1 = vnoise(p / 13.0);
    float n2 = vnoise(p / 44.0 + 3.0);
    float n3 = vnoise(p / 170.0 + 8.0);
    float canopy = smoothstep(0.40, 0.62, n1 * 0.55 + n2 * 0.45);
    canopy = mix(canopy, 0.55, smoothstep(5.0, 28.0, px));
    vec3 grass = mix(srgb(vec3(0.28, 0.40, 0.16)), srgb(vec3(0.40, 0.48, 0.22)), n3);
    vec3 tree = mix(srgb(vec3(0.08, 0.17, 0.07)), srgb(vec3(0.15, 0.27, 0.10)), n2);
    tree *= 0.85 + 0.3 * vnoise(p / 4.0);
    return mix(grass, tree, canopy);
  }

  vec3 airportGrass(vec2 p, float px) {
    vec2 dir = vec2(0.766, 0.643);
    float s = dot(p, dir) / 24.0;
    float stripe = smoothstep(0.3, 0.7, abs(fract(s) - 0.5) * 2.0);
    stripe = mix(stripe, 0.5, smoothstep(6.0, 24.0, px));
    vec3 a = srgb(vec3(0.43, 0.50, 0.26));
    vec3 b = srgb(vec3(0.36, 0.44, 0.22));
    vec3 col = mix(a, b, stripe);
    col *= 0.9 + 0.2 * vnoise(p / 7.0) + 0.1 * vnoise(p / 90.0);
    return mix(col, col * vec3(1.1, 1.0, 0.8), smoothstep(0.55, 0.8, vnoise(p / 60.0 + 4.0)) * 0.5);
  }
`;

const TERRAIN_COLOR = /* glsl */ `
  vec2 tP = vWorldPos.xz;
  float tDist = length(vWorldPos - cameraPosition);
  float tPx = max(length(dFdx(tP)), length(dFdy(tP))); // metres per pixel

  vec2 tUv0 = (tP - uBounds.xy) * uBounds.zw;
  bool tOutside = tUv0.x < 0.0 || tUv0.x > 1.0 || tUv0.y < 0.0 || tUv0.y > 1.0;

  // tiny noise warp so the shoreline is not a pixelated bitmap edge
  vec2 tWarp = (vec2(vnoise(tP / 38.0), vnoise(tP / 38.0 + 71.0)) - 0.5) * 16.0 * (1.0 - smoothstep(10.0, 60.0, tPx))
             + (vec2(vnoise(tP / 9.0), vnoise(tP / 9.0 + 43.0)) - 0.5) * 4.0 * (1.0 - smoothstep(3.0, 20.0, tPx));
  vec2 tUv = tUv0 + tWarp * uBounds.zw;
  vec2 tGx = dFdx(tUv0);
  vec2 tGy = dFdy(tUv0);
  vec3 tMask = textureGrad(uMask, tUv, tGx, tGy).rgb;
  float tBlurR = textureGrad(uMask, tUv, tGx * 14.0, tGy * 14.0).r;
  if (tOutside) {
    tMask = vec3(tP.y > uMaxBound.y ? 1.0 : 0.0, 0.0, 0.0);
    tBlurR = tMask.r;
  }

  float tAA = clamp(fwidth(tMask.r) * 0.7, 0.03, 0.45);
  float tWater = smoothstep(0.5 - tAA, 0.5 + tAA, tMask.r);
  float tParkAA = clamp(fwidth(tMask.g) * 0.7, 0.03, 0.45);
  float tPark = smoothstep(0.5 - tParkAA, 0.5 + tParkAA, tMask.g) * (1.0 - tWater);
  float tAirAA = clamp(fwidth(tMask.b) * 0.7, 0.03, 0.45);
  float tAir = smoothstep(0.5 - tAirAA, 0.5 + tAirAA, tMask.b) * (1.0 - tWater);
  float tShore = smoothstep(0.985, 0.6, tBlurR);

  vec3 tLand = vec3(0.0);
  if (tWater < 0.999) {
    float manh = 1.0 - smoothstep(-7400.0, -6200.0, tP.x);
    vec3 urban;
    if (manh >= 0.999) urban = urbanColor(tP, tPx, 1.0);
    else if (manh <= 0.001) urban = urbanColor(tP, tPx, 0.0);
    else urban = mix(urbanColor(tP, tPx, 0.0), urbanColor(tP, tPx, 1.0), manh); // grids cross-fade, never shear
    vec3 park = parkColor(tP, tPx);
    vec3 airport = airportGrass(tP, tPx);
    tLand = mix(urban * vec3(1.05, 1.0, 0.95), park, tPark);
    tLand = mix(tLand, airport, tAir);
  }

  vec3 tWaterNormal = vec3(0.0, 1.0, 0.0);
  float tWaterRough = 0.1;
  vec3 tWaterCol = vec3(0.0);
  if (tWater > 0.001) {
    vec2 slope = waterSlope(tP, tPx, uTime);
    slope *= 1.0 - 0.45 * tShore;
    tWaterNormal = normalize(vec3(-slope.x, 1.0, -slope.y));
    vec3 deepC = srgb(vec3(0.14, 0.17, 0.14));
    vec3 shallowC = srgb(vec3(0.24, 0.28, 0.24));
    tWaterCol = mix(deepC, shallowC, tShore * 0.8);
    float wPatch = vnoise(tP / 520.0 + 9.0);
    tWaterCol *= 0.8 + 0.4 * wPatch;
    tWaterCol = mix(tWaterCol, tWaterCol * vec3(0.9, 1.05, 0.95), vnoise(tP / 130.0 + 2.0));
    tWaterRough = clamp(0.08 + 0.05 * wPatch + smoothstep(6.0, 150.0, tPx) * 0.08, 0.05, 0.2);
  }

  vec3 tCol = mix(tLand, tWaterCol, tWater);
  float tLum = dot(tCol, vec3(0.299, 0.587, 0.114));
  tCol = mix(tCol, vec3(tLum), 0.35 * smoothstep(2500.0, 30000.0, tDist));
  diffuseColor.rgb = tCol;
`;

export function createTerrain(maskImage, meta, { quality = 'high' } = {}) {
  const low = quality === 'low';
  const b = validateBounds(meta);
  const sizeX = b.maxX - b.minX;
  const sizeZ = b.maxZ - b.minZ;
  const px = readMaskPixels(maskImage);

  // CPU lookups (nearest pixel; row 0 = minZ = north).
  function pixelIndex(x, z) {
    const u = (x - b.minX) / sizeX;
    const v = (z - b.minZ) / sizeZ;
    if (!(u >= 0 && u < 1 && v >= 0 && v < 1)) return -1;
    const ix = Math.min(px.width - 1, Math.floor(u * px.width));
    const iy = Math.min(px.height - 1, Math.floor(v * px.height));
    return (iy * px.width + ix) * 4;
  }
  function isWater(x, z) {
    const i = pixelIndex(x, z);
    if (i < 0) return z > b.maxZ;
    return px.data[i] > 127;
  }
  function isLand(x, z) {
    return !isWater(x, z);
  }
  function isPark(x, z) {
    const i = pixelIndex(x, z);
    return i >= 0 && px.data[i] <= 127 && px.data[i + 1] > 127;
  }
  function isAirport(x, z) {
    const i = pixelIndex(x, z);
    return i >= 0 && px.data[i] <= 127 && px.data[i + 2] > 127;
  }
  function surfaceAt(x, z) {
    return isWater(x, z) ? 'water' : 'grass';
  }

  // GPU mask texture.
  const maskTexture = new THREE.Texture(maskImage);
  maskTexture.colorSpace = THREE.NoColorSpace;
  maskTexture.flipY = false;
  maskTexture.wrapS = THREE.ClampToEdgeWrapping;
  maskTexture.wrapT = THREE.ClampToEdgeWrapping;
  maskTexture.generateMipmaps = true;
  maskTexture.minFilter = THREE.LinearMipmapLinearFilter;
  maskTexture.magFilter = THREE.LinearFilter;
  maskTexture.anisotropy = low ? 2 : 8;
  maskTexture.needsUpdate = true;

  const uniforms = {
    uMask: { value: maskTexture },
    uBounds: { value: new THREE.Vector4(b.minX, b.minZ, 1 / sizeX, 1 / sizeZ) },
    uMaxBound: { value: new THREE.Vector2(b.maxX, b.maxZ) },
    uTime: { value: 0 },
  };

  const material = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.92, metalness: 0 });
  material.polygonOffset = true;
  material.polygonOffsetFactor = 1;
  material.polygonOffsetUnits = 1;
  material.customProgramCacheKey = () => `terrain-${low ? 'low' : 'high'}`;
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = `varying vec3 vWorldPos;\n${shader.vertexShader}`.replace(
      '#include <begin_vertex>',
      '#include <begin_vertex>\n  vWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;',
    );
    let frag = shader.fragmentShader;
    frag = `${low ? '#define TERRAIN_LOW\n' : ''}${frag}`;
    frag = frag.replace('void main() {', `${TERRAIN_FUNCS}\nvoid main() {`);
    frag = frag.replace('#include <color_fragment>', `#include <color_fragment>\n${TERRAIN_COLOR}`);
    // extra aerial perspective on the ground only: distance desaturation toward the fog colour
    frag = frag.replace(
      '#include <fog_fragment>',
      `#include <fog_fragment>
#ifdef USE_FOG
  gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor, 0.5 * (1.0 - exp(-pow(tDist * 1.5e-5, 1.5))));
#endif`,
    );
    frag = frag.replace(
      '#include <logdepthbuf_fragment>',
      `#include <logdepthbuf_fragment>\n#ifdef USE_LOGDEPTHBUF\n  gl_FragDepth = min(gl_FragDepth + ${GROUND_DEPTH_BIAS}, 1.0);\n#endif`,
    );
    frag = frag.replace(
      '#include <roughnessmap_fragment>',
      '#include <roughnessmap_fragment>\n  roughnessFactor = mix(0.92, tWaterRough, tWater);',
    );
    frag = frag.replace(
      '#include <lights_physical_fragment>',
      '#include <lights_physical_fragment>\n  material.specularColor = vec3(mix(0.015, 0.025, tWater));\n  material.specularF90 = mix(0.3, 0.55, tWater); // hazy harbour water: muted sky reflection',
    );
    frag = frag.replace(
      '#include <normal_fragment_maps>',
      '#include <normal_fragment_maps>\n  normal = normalize((viewMatrix * vec4(tWaterNormal, 0.0)).xyz);',
    );
    shader.fragmentShader = frag;
  };

  const geometry = new THREE.PlaneGeometry(PLANE_SIZE, PLANE_SIZE, PLANE_SEGMENTS, PLANE_SEGMENTS);
  geometry.rotateX(-Math.PI / 2);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'terrain';
  mesh.frustumCulled = false;
  mesh.receiveShadow = !low;

  const object = new THREE.Group();
  object.name = 'terrain-root';
  object.add(mesh);

  function update(_camera, timeSec = 0) {
    uniforms.uTime.value = timeSec;
  }

  return { object, isWater, isLand, isPark, isAirport, surfaceAt, update };
}
