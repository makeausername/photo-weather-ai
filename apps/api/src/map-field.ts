import type { MapField, MapSample } from "@photo-weather/shared";
import type { RuntimeOpenMeteoConfig } from "./weather-provider.js";
import { z } from "zod";
type Point = { latitude: number; longitude: number };
const step = 0.125;
export function samplingArea({ latitude, longitude }: Point) {
  const lat = Math.round(latitude / step) * step,
    lon = Math.round(longitude / step) * step;
  if (Math.abs(lat) > 85 - step || Math.abs(lon) > 180 - step) throw Error("Unsupported coverage");
  const bounds: MapField["bounds"] = [lat - step, lon - step, lat + step, lon + step];
  const points = Array.from({ length: 9 }, (_, i) => ({
    latitude: lat + (1 - Math.floor(i / 3)) * step,
    longitude: lon + ((i % 3) - 1) * step,
  }));
  return { bounds, points };
}
const series = z.array(z.number().finite().nullable()).max(240);
const responseSchema = z
  .array(
    z.object({
      location_id: z.number().int().min(0).max(8).optional(),
      latitude: z.number().finite(),
      longitude: z.number().finite(),
      utc_offset_seconds: z.literal(0),
      hourly_units: z.object({
        temperature_2m: z.literal("°C"),
        cloud_cover_low: z.literal("%"),
        wind_speed_10m: z.literal("m/s"),
        wind_direction_10m: z.literal("°"),
      }),
      hourly: z.object({
        time: z.array(z.number().int().positive()).min(1).max(240),
        cloud_cover_low: series,
        temperature_2m: series,
        wind_speed_10m: series,
        wind_direction_10m: series,
      }),
    }),
  )
  .length(9);
function valid(v: number | null | undefined, min: number, max: number) {
  return v != null && v >= min && v <= max ? v : null;
}
export function parseMapField(input: unknown, area: ReturnType<typeof samplingArea>): MapField {
  const rows = responseSchema.parse(input);
  const times = rows[0]!.hourly.time;
  if (times.some((t, i) => i > 0 && t - times[i - 1]! !== 3600))
    throw Error("Invalid forecast interval");
  for (const [i, r] of rows.entries()) {
    const point = area.points[i]!;
    if (
      (r.location_id ?? i) !== i ||
      Math.abs(r.latitude - point.latitude) > 0.25 ||
      Math.abs(r.longitude - point.longitude) > 0.25 ||
      Object.values(r.hourly).some((a) => a.length !== times.length) ||
      r.hourly.time.some((t, j) => t !== times[j])
    )
      throw Error("Misaligned field");
  }
  return {
    bounds: area.bounds,
    fetchedAt: Date.now(),
    frames: times.map((t, j) => ({
      time: t * 1000,
      samples: rows.map(
        ({ hourly: h }): MapSample => ({
          temperature: valid(h.temperature_2m[j], -100, 70),
          low: valid(h.cloud_cover_low[j], 0, 100),
          speed: valid(h.wind_speed_10m[j], 0, 150),
          direction: valid(h.wind_direction_10m[j], 0, 360),
        }),
      ),
    })),
  };
}
export function createFieldLoader() {
  const cache = new Map<string, { until: number; promise: Promise<MapField> }>();
  let inFlight = 0,
    coolUntil = 0;
  return (point: Point, config: RuntimeOpenMeteoConfig) => {
    if (!config.enabled || !config.realCallEnabled) throw Error("Disabled");
    const area = samplingArea(point);
    const customer = config.mode === "customer";
    const endpoint = new URL("/v1/forecast", config.endpoint);
    if (
      endpoint.origin !==
        (customer ? "https://customer-api.open-meteo.com" : "https://api.open-meteo.com") ||
      (customer && !config.apiKey)
    )
      throw Error("Unavailable provider");
    const now = Date.now();
    const key = [config.mode, config.configUpdatedAt, ...area.bounds].join(":");
    const hit = cache.get(key);
    if (hit && hit.until > now) return hit.promise;
    if (inFlight >= 3 || coolUntil > now) throw Error("Busy");
    endpoint.search = new URLSearchParams({
      latitude: area.points.map((p) => p.latitude).join(","),
      longitude: area.points.map((p) => p.longitude).join(","),
      hourly: "cloud_cover_low,wind_speed_10m,wind_direction_10m,temperature_2m",
      wind_speed_unit: "ms",
      timeformat: "unixtime",
      timezone: "GMT",
      past_days: "1",
      forecast_days: "8",
    }).toString();
    if (customer) endpoint.searchParams.set("apikey", config.apiKey!);
    inFlight++;
    const promise = (async () => {
      try {
        const r = await fetch(endpoint, {
          signal: AbortSignal.timeout(Math.min(12000, config.timeoutMs)),
          redirect: "error",
        });
        if (r.status === 429) coolUntil = Date.now() + 60000;
        if (!r.ok) throw Error("Field unavailable");
        return parseMapField(await r.json(), area);
      } finally {
        inFlight--;
      }
    })().catch(() => {
      cache.delete(key);
      throw Error("Field unavailable");
    });
    cache.set(key, { until: now + 15 * 60000, promise });
    if (cache.size > 48) cache.delete(cache.keys().next().value!);
    return promise;
  };
}
