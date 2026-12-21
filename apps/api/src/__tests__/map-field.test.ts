import { afterEach, it, expect, vi } from "vitest";
import Fastify from "fastify";
import { samplingArea, createFieldLoader, parseMapField } from "../map-field.js";
import { readRuntimeOpenMeteoConfig } from "../weather-provider.js";
import { registerMapRoutes } from "../map-routes.js";

const point = { latitude: 33.72084, longitude: 111.64365 };
const area = samplingArea(point);
const source = () =>
  area.points.map((p, i) => ({
    ...p,
    location_id: i,
    utc_offset_seconds: 0,
    hourly_units: {
      temperature_2m: "°C",
      cloud_cover_low: "%",
      wind_speed_10m: "m/s",
      wind_direction_10m: "°",
    },
    hourly: {
      time: [1797724800, 1797728400],
      cloud_cover_low: [i, 110],
      temperature_2m: [-5, null],
      wind_speed_10m: [0, -1],
      wind_direction_10m: [360, 370],
    },
  }));
afterEach(() => {
  vi.unstubAllGlobals();
});
it("keeps WGS84 north-west order, UTC milliseconds and true zero values", () => {
  expect(area.bounds).toEqual([33.625, 111.5, 33.875, 111.75]);
  expect(area.points[0]).toEqual({ latitude: 33.875, longitude: 111.5 });
  expect(area.points[8]).toEqual({ latitude: 33.625, longitude: 111.75 });
  const { frames } = parseMapField(source(), area);
  expect(frames[0]?.time).toBe(1797724800000);
  expect(frames[0]?.samples[0]).toEqual({ low: 0, temperature: -5, speed: 0, direction: 360 });
  expect(frames[1]?.samples[4]).toEqual({
    low: null,
    temperature: null,
    speed: null,
    direction: null,
  });
});
it("rejects inconsistent timestamps, units, coordinates and incomplete grids", () => {
  for (const change of [
    (r: ReturnType<typeof source>) => r.pop(),
    (r: ReturnType<typeof source>) => r.reverse(),
    (r: ReturnType<typeof source>) => (r[4]!.hourly.time[0] = 123),
    (r: ReturnType<typeof source>) => (r[7]!.hourly_units.wind_speed_10m = "km/h"),
    (r: ReturnType<typeof source>) => (r[5]!.longitude = 30),
  ]) {
    const rows = source();
    change(rows);
    expect(() => parseMapField(rows, area)).toThrow();
  }
});
it("coalesces nearby lookups and respects provider state, origins and backoff", async () => {
  const load = createFieldLoader();
  const cfg = await readRuntimeOpenMeteoConfig({
    env: { NODE_ENV: "production", OPEN_METEO_ENABLED: "true" },
  });
  const upstream = vi.fn(async (_url: URL) => Response.json(source()));
  vi.stubGlobal("fetch", upstream);
  expect(() => load(point, { ...cfg, realCallEnabled: false })).toThrow();
  expect(() =>
    load(point, { ...cfg, mode: "customer", endpoint: "https://example.test", apiKey: "private" }),
  ).toThrow();
  const pending = load(point, cfg);
  expect(load({ ...point, latitude: 33.721 }, cfg)).toBe(pending);
  await pending;
  expect(upstream).toHaveBeenCalledTimes(1);
  const url = upstream.mock.calls[0]![0];
  expect(url.searchParams.get("latitude")?.split(",")).toHaveLength(9);
  expect(url.searchParams.has("apikey")).toBe(false);
  upstream.mockResolvedValueOnce(new Response(null, { status: 429 }));
  await expect(load({ ...point, latitude: 36 }, cfg)).rejects.toThrow();
  expect(() => load({ ...point, latitude: 35 }, cfg)).toThrow();
  expect(upstream).toHaveBeenCalledTimes(2);
});
it("never requests upstream data in test mode, or accepts extra location metadata", async () => {
  const app = Fastify();
  registerMapRoutes(app, { env: { NODE_ENV: "test" } });
  const upstream = vi.fn();
  vi.stubGlobal("fetch", upstream);
  try {
    const url = "/maps/weather-field";
    const denied = await app.inject({ url, method: "POST", payload: point });
    expect(denied.statusCode).toBe(503);
    expect(denied.headers["cache-control"]).toContain("no-store");
    expect(
      (await app.inject({ url, method: "POST", payload: { ...point, name: "unnecessary" } }))
        .statusCode,
    ).toBe(400);
    expect(upstream).not.toHaveBeenCalled();
  } finally {
    await app.close();
  }
});
