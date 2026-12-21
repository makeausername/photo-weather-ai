import type { AstroServiceTerrainRegion } from "./astro-service-client.js";

type Point = { latitude: number; longitude: number };
type Sample = Point & { east: number; north: number };
const km = 111.195;
const degrees = Math.PI / 180;
const pressure = [1000, 975, 950, 925, 900, 850, 800, 750, 700, 650, 600, 550, 500, 450, 400, 350];
export function elevationGrid({ latitude, longitude }: Point) {
  if (Math.abs(latitude) > 85) throw new RangeError("Outside map coverage");
  const points: Sample[] = [];
  const step = 1.25;
  const push = (east: number, north: number) =>
    points.push({
      east,
      north,
      latitude: +(latitude + north / km).toFixed(5),
      longitude: +(
        ((longitude + east / (km * Math.cos(latitude * degrees)) + 540) % 360) -
        180
      ).toFixed(5),
    });
  for (let r = 4; r >= -4; r--) for (let c = -4; c <= 4; c++) push(c * step, r * step);
  for (let i = -12; i <= 12; i++) if (i % 3) push((i * step) / 3, 0);
  return points;
}

export function terrainSamples(points: Sample[], values: unknown) {
  if (!Array.isArray(values) || values.length !== 97 || points.length !== 97)
    throw new Error("Incomplete elevation response");
  const samples = points.map((p, i) => {
    const z: unknown = values[i];
    if (typeof z !== "number" || !Number.isFinite(z) || z < -500 || z > 9000)
      throw new Error("Invalid elevation sample");
    return { ...p, z: Math.round(z), distance: Math.hypot(p.east, p.north) };
  });
  const disk = samples.filter((p) => p.distance <= 5);
  const low = (radius: number) =>
    Math.min(...disk.filter((p) => p.distance <= radius).map((p) => p.z));
  const row = samples.filter((p) => p.north === 0).sort((a, b) => a.east - b.east);
  const valley = row.reduce((a, b) => (a.z <= b.z ? a : b));
  const region: AstroServiceTerrainRegion = {
    available: true,
    elevationMeters: samples[40]!.z,
    minElevation1km: low(1),
    minElevation3km: low(3),
    minElevation5km: low(5),
    maxElevation5km: Math.max(...disk.map((p) => p.z)),
    avgElevation5km: Math.round(disk.reduce((sum, p) => sum + p.z, 0) / disk.length),
    sampleCount: disk.length,
    validSampleCount: disk.length,
    datasetName: "Open-Meteo / Copernicus GLO-90",
  };
  return {
    region,
    valley,
    grid: samples.slice(0, 81).map((p) => p.z),
    profile: row.map((p) => p.z),
    bounds: [
      samples[72]!.latitude,
      samples[0]!.longitude,
      samples[0]!.latitude,
      samples[8]!.longitude,
    ],
  };
}

type Column = {
  time: number;
  bottom: number | null;
  top: number | null;
  state: "cloud" | "clear" | "missing" | "open";
};
// A pressure level samples a height, not a cloud boundary. Only report a
// bracket when adjacent levels resolve both edges of the same lowest deck.
export function cloudColumn(
  hourly: Record<string, unknown>,
  index: number,
  ground: number,
): Column {
  function at(key: string) {
    const values = hourly[key];
    const value: unknown = Array.isArray(values) ? values[index] : undefined;
    return typeof value === "number" && Number.isFinite(value) ? value : null;
  }
  const time = (at("time") ?? 0) * 1000;
  const surface = at("surface_pressure");
  const empty: Column = { time, bottom: null, top: null, state: "missing" };
  if (!surface || !time) return empty;
  let previous: number | undefined,
    bottom: number | null = null,
    inside = false;
  for (const p of pressure) {
    if (p > surface) continue;
    const z = at("geopotential_height_" + p + "hPa"),
      cover = at("cloud_cover_" + p + "hPa");
    if (z == null || cover == null || cover < 0 || cover > 100) return empty;
    if (z < ground) continue;
    if (previous != null && z <= previous) return empty;
    if (!inside && z > ground + 3000)
      return { ...empty, state: previous == null ? "missing" : "clear" };
    if (cover >= 50 && !inside) {
      inside = true;
      if (previous != null) bottom = Math.round((previous + z) / 2);
    } else if (cover < 50 && inside && previous != null) {
      return { time, bottom, top: Math.round((previous + z) / 2), state: "cloud" };
    }
    previous = z;
  }
  return { ...empty, bottom, state: inside ? "open" : "missing" };
}

function cached<T, P extends Point = Point>(ttl: number, load: (point: P) => Promise<T>) {
  const entries = new Map<string, { until: number; promise: Promise<T> }>();
  return (point: P) => {
    const key =
      point.latitude.toFixed(5) +
      "," +
      point.longitude.toFixed(5) +
      ("z" in point ? "," + String(point.z) : "");
    const hit = entries.get(key);
    if (hit && hit.until > Date.now()) return hit.promise;
    const promise = load(point).catch((error: unknown) => {
      if (entries.get(key)?.promise === promise) entries.delete(key);
      throw error;
    });
    entries.set(key, { until: Date.now() + ttl, promise });
    if (entries.size > 128) entries.delete(entries.keys().next().value!);
    return promise;
  };
}
async function request(path: string, query: Record<string, string>) {
  const response = await fetch(
    "https://api.open-meteo.com/v1/" + path + "?" + new URLSearchParams(query),
    { signal: AbortSignal.timeout(6500) },
  );
  if (!response.ok) throw new Error("Elevation or cloud data unavailable");
  return response.json() as Promise<{ elevation?: unknown; hourly?: Record<string, unknown> }>;
}
export const loadMountain = cached(86400000, async (point) => {
  const samples = elevationGrid(point);
  const data = await request("elevation", {
    latitude: samples.map((p) => p.latitude).join(","),
    longitude: samples.map((p) => p.longitude).join(","),
  });
  return terrainSamples(samples, data.elevation);
});
export const loadColumns = cached(900000, async (point) => {
  const { valley } = await loadMountain(point);
  return loadValleyColumns(valley);
});
export const loadValleyColumns = cached(900000, async (valley: Point & { z: number }) => {
  const variables = pressure.flatMap((p) => [
    "cloud_cover_" + p + "hPa",
    "geopotential_height_" + p + "hPa",
  ]);
  const { hourly } = await request("forecast", {
    latitude: String(valley.latitude),
    longitude: String(valley.longitude),
    elevation: String(valley.z),
    timeformat: "unixtime",
    hourly: ["surface_pressure", ...variables].join(","),
    past_days: "1",
    forecast_days: "9",
  });
  if (!hourly || !Array.isArray(hourly.time)) throw new Error("Missing pressure levels");
  return hourly.time.map((_, i) => cloudColumn(hourly, i, valley.z)).filter((v) => v.time > 0);
});
export function usePublicElevation(env: NodeJS.ProcessEnv) {
  return (
    env.NODE_ENV !== "test" &&
    env.OPEN_METEO_ENABLED === "true" &&
    !["0", "false", "no"].includes(env.ENABLE_OPEN_METEO_ELEVATION?.toLowerCase() ?? "") &&
    !env.OPEN_METEO_ELEVATION_URL
  );
}
