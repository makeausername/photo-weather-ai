import type { MapSample } from "@photo-weather/shared";

export type Layer = "low" | "speed" | "temperature";
export const layers = {
  low: {
    label: "低云",
    unit: "%",
    min: 0,
    max: 100,
    colors: ["#154944", "#2d8890", "#81bfc9", "#dde5f5", "#fff9e1"],
  },
  speed: {
    label: "风速",
    unit: "m/s",
    min: 0,
    max: 16,
    colors: ["#313e78", "#217d9a", "#43b790", "#e4c553", "#e97449"],
  },
  temperature: {
    label: "气温",
    unit: "°C",
    min: -20,
    max: 40,
    colors: ["#4c469e", "#298ac6", "#54b19f", "#eccb64", "#cf553c"],
  },
};
const rad = Math.PI / 180;
export function sampleAt(samples: MapSample[], u: number, v: number, layer: Layer) {
  if (u < 0 || v < 0 || u > 2 || v > 2) return null;
  const i = Math.min(1, Math.floor(u)),
    j = Math.min(1, Math.floor(v));
  const a = u - i,
    b = v - j;
  let value = 0,
    x = 0,
    y = 0,
    wind = true;
  for (let k = 0; k < 4; k++) {
    const weight = (k % 2 ? a : 1 - a) * (k > 1 ? b : 1 - b);
    if (!weight) continue;
    const p = samples[3 * j + i + (k % 2) + (k > 1 ? 3 : 0)];
    const scalar = p?.[layer];
    if (!p || scalar == null) return null;
    value += weight * scalar;
    // Meteorological bearings point towards the source. Screen y increases southward.
    if (p.speed == null || p.direction == null) wind = false;
    else {
      x -= weight * p.speed * Math.sin(p.direction * rad);
      y += weight * p.speed * Math.cos(p.direction * rad);
    }
  }
  return { value, wind: wind ? { x, y } : null };
}

export function bearing(angle: number) {
  return ((angle % 360) + 360) % 360;
}
export function ridgeAt(horizon: (number | null)[] | undefined, az: number) {
  if (horizon?.length !== 360) return null;
  const angle = bearing(az),
    i = Math.floor(angle),
    frac = angle - i;
  const a = horizon[i],
    b = horizon[(i + 1) % 360];
  if (a == null || frac === 0) return a ?? null;
  return b == null ? null : a + (b - a) * frac;
}
export type Direction = { azimuth: number; altitude: number };
// Rectilinear 36 × 24 mm frame at ten drawing units per millimetre.
export function projectSky(body: Direction, center: Direction, mm: number) {
  const diff = (body.azimuth - center.azimuth) * rad,
    alt = body.altitude * rad,
    pitch = center.altitude * rad;
  const forward = Math.cos(alt) * Math.cos(diff);
  const depth = forward * Math.cos(pitch) + Math.sin(alt) * Math.sin(pitch);
  if (depth <= 0.001) return null;
  return {
    x: 180 + (10 * mm * Math.cos(alt) * Math.sin(diff)) / depth,
    y: 120 - (10 * mm * (Math.sin(alt) * Math.cos(pitch) - forward * Math.sin(pitch))) / depth,
  };
}
export function ridgePaths(horizon: (number | null)[] | undefined, center: Direction, mm: number) {
  const paths: string[] = [];
  let path = "",
    last = 0;
  function finish() {
    if (path) paths.push(path + "L" + last + " 240Z");
    path = "";
  }
  if (!horizon) return [];
  const pitch = center.altitude * rad,
    focal = mm * 10;
  // Trace rays through the image plane. Missing bearings break the silhouette.
  function clearance(x: number, y: number) {
    const up = focal * Math.sin(pitch) + (120 - y) * Math.cos(pitch);
    const forward = focal * Math.cos(pitch) - (120 - y) * Math.sin(pitch);
    const az = center.azimuth + Math.atan2(x - 180, forward) / rad;
    const alt = Math.atan2(up, Math.hypot(forward, x - 180)) / rad;
    const ridge = ridgeAt(horizon, az);
    return ridge == null ? null : alt - ridge;
  }
  for (let x = 0; x <= 360; x += 2) {
    let top = 0,
      bottom = 240;
    const base = clearance(x, bottom);
    if (base == null || base > 0) {
      finish();
      continue;
    }
    for (let k = 0; k < 10; k++) {
      const mid = (top + bottom) / 2;
      const delta = clearance(x, mid);
      if (delta == null) {
        bottom = NaN;
        break;
      }
      if (delta > 0) top = mid;
      else bottom = mid;
    }
    if (!Number.isFinite(bottom)) {
      finish();
      continue;
    }
    if (!path) path = "M" + x + " 240";
    path += "L" + x + " " + bottom.toFixed(1);
    last = x;
  }
  finish();
  return paths;
}
