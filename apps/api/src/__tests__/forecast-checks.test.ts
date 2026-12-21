import Fastify from "fastify";
import { describe, it, expect, vi } from "vitest";
import type { WeatherDataBundle } from "@photo-weather/weather";
import { stationCount, startVerification, verificationBatch } from "../forecast-checks.js";
const cleanup = vi.hoisted(() => vi.fn());
vi.mock("@photo-weather/db", () => ({
  getPrismaClient: async () => ({ forecastCheck: { deleteMany: cleanup } }),
}));
const at = Date.parse("2026-12-21T10:00:00Z"),
  hour = 3600000;
const coordinates = { latitude: 31.23962, longitude: 121.496037, system: "wgs84" as const };
const bundle = {
  dataMode: "real",
  providerCode: "qweather",
  current: {
    provider: "qweather",
    dataKind: "observation",
    observedAt: new Date(at).toISOString(),
    coordinates,
    temperatureCelsius: 2,
    windSpeedMetersPerSecond: 3,
    cloudCoverPercent: 56,
  },
  hourly: [-1, 0, 1, 2, 7, 25, 73].map((n) => ({
    time: new Date(at + n * hour).toISOString(),
    temperature: 1,
    windSpeed: 0,
    cloudTotal: 0,
    precipitationAmountMm: 0,
  })),
} as unknown as WeatherDataBundle;
describe("prospective forecast verification", () => {
  it("buckets future hours without hindcasts, unavailable fields or invalid samples", () => {
    const batch = verificationBatch(bundle, coordinates, at + 60000)!;
    expect(batch.rows.map((r) => r.lead)).toEqual(["1–6 小时", "6–24 小时", "24–72 小时"]);
    expect(batch.observation?.actualRain).toBeNull();
    expect(batch.rows[0]?.rain).toBe(false);
    expect(verificationBatch({ ...bundle, dataMode: "mock" }, coordinates, at)).toBeUndefined();
    expect(
      verificationBatch(
        { ...bundle, hourly: [{ ...bundle.hourly[4]!, missingFields: ["cloudTotal"] }] },
        coordinates,
        at,
      )?.rows,
    ).toHaveLength(0);
  });
  it("rejects synthetic, future, stale, off-hour and different-coordinate observations", () => {
    const batch = (current: WeatherDataBundle["current"], now = at) =>
      verificationBatch({ ...bundle, current }, coordinates, now)?.observation;
    expect(batch({ ...bundle.current!, dataKind: "forecast" })).toBeUndefined();
    expect(batch(bundle.current, at - 1)).toBeUndefined();
    expect(batch(bundle.current, at + hour + 1)).toBeUndefined();
    expect(
      batch({ ...bundle.current!, observedAt: new Date(at - 11 * 60000).toISOString() }),
    ).toBeUndefined();
    expect(
      batch({ ...bundle.current!, coordinates: { ...coordinates, latitude: 32 } }),
    ).toBeUndefined();
  });
  it("runs a bounded set once per time slot and stops on shutdown", async () => {
    const app = Fastify();
    const getWeatherDataBundle = vi.fn(async () => ({ ...bundle, dataMode: "mock" as const }));
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    try {
      vi.setSystemTime(new Date("2026-12-21T00:07:00Z"));
      startVerification(app, { WEATHER_VERIFY_STATIONS: "2" }, { getWeatherDataBundle });
      await vi.advanceTimersByTimeAsync(6 * 60000);
      expect(cleanup).toHaveBeenCalledOnce();
      expect(getWeatherDataBundle).toHaveBeenCalledTimes(2);
      await app.close();
      await vi.advanceTimersByTimeAsync(6 * hour);
      expect(getWeatherDataBundle).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
  it("does not spend provider quota by default", () => {
    expect(stationCount({})).toBe(0);
    expect(stationCount({ WEATHER_VERIFY_STATIONS: "9000" })).toBe(0);
    expect(stationCount({ WEATHER_VERIFY_STATIONS: "8" })).toBe(8);
  });
});
