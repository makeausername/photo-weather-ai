import { describe, it, expect } from "vitest";
import type { AdminOperations, HourSample } from "@photo-weather/shared";
import { periods, lastDay, totals, hour } from "./admin-operations";
const now = Date.parse("2026-05-03T00:00:00+08:00");
const sample: HourSample = {
  hour: now,
  requests: 5,
  failures: 1,
  cached: 2,
  stale: 1,
  totalMs: 621,
  lastMs: 31,
  lastAt: now,
  lastStatus: 200,
};
const data: AdminOperations = {
  startedAt: now - hour / 2,
  sampledAt: now + 20000,
  publicElevation: true,
  resources: { cpuPercent: null, memory: { total: 1, used: 0 }, disk: null },
  services: {
    forecast: [{ ...sample, hour: now - hour, requests: 2 }, sample],
    places: [],
    terrain: [],
    reverse: [],
  },
};
describe("运行总览", () => {
  it("uses Shanghai midnights and leaves hours before startup blank", () => {
    expect(periods(data, true).map((p) => p.value)).toEqual([null, null, null, null, null, 2, 5]);
    expect(
      periods({ ...data, startedAt: now - 2 * hour }, false)
        .slice(-4)
        .map((p) => p.value),
    ).toEqual([null, 0, 2, 5]);
  });
  it("separates no samples from successful traffic and excludes failed responses from cache hits", () => {
    expect(totals([])).toMatchObject({ success: "—", cache: "—", average: "—" });
    expect(totals([sample])).toMatchObject({ success: "80.0%", cache: "50.0%", average: "124 ms" });
    expect(
      lastDay(data)
        .filter((s) => s.attention)
        .map((s) => s.key),
    ).toEqual(["forecast"]);
    expect(lastDay({ ...data, sampledAt: now + 24 * hour }).some((s) => s.attention)).toBe(false);
  });
});
