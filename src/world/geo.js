// Local tangent-plane projection centred on the LaGuardia airport reference point.
// World frame: +X east, +Y up, -Z north, 1 unit = 1 metre.
export const ORIGIN = { lat: 40.7769, lon: -73.874 };
export const FIELD_ELEVATION_FT = 21;
export const MAGNETIC_VARIATION_DEG = -13; // 13° West: magnetic = true + 13

const M_PER_DEG_LAT = 110574;
const M_PER_DEG_LON = 111320 * Math.cos((ORIGIN.lat * Math.PI) / 180);

export function project(lat, lon) {
  return { x: (lon - ORIGIN.lon) * M_PER_DEG_LON, z: -(lat - ORIGIN.lat) * M_PER_DEG_LAT };
}

export function unproject(x, z) {
  return { lat: ORIGIN.lat - z / M_PER_DEG_LAT, lon: ORIGIN.lon + x / M_PER_DEG_LON };
}

export function trueToMagnetic(trueDeg) {
  return (((trueDeg - MAGNETIC_VARIATION_DEG) % 360) + 360) % 360;
}
