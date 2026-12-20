import { describe, expect, it, vi } from "vitest";
import Fastify from "fastify";
import { registerMapRoutes } from "../map-routes.js";
import { elevationGrid, terrainSamples, cloudColumn } from "../mountain-profile.js";
const point = { latitude: 33.72084, longitude: 111.64365 };
describe("mountain sampling", () => {
  it("keeps the forecast, north-up raster and west-east transect on the same point", () => {
    const grid = elevationGrid(point);
    expect(grid).toHaveLength(97);
    expect(grid[40]).toMatchObject(point);
    const result = terrainSamples(
      grid,
      grid.map((p) => 2000 + p.east * 100),
    );
    expect(result.profile).toHaveLength(25);
    expect(result.profile[12]).toEqual(result.grid[40]);
    expect(result.region).toMatchObject({
      elevationMeters: 2000,
      minElevation5km: 1500,
      maxElevation5km: 2500,
    });
    expect(result.valley.east).toBe(-5);
    expect(result.bounds[0]).toBeLessThan(point.latitude);
    expect(result.bounds[3]).toBeGreaterThan(point.longitude);
  });
  it("rejects partial data and handles the date line", () => {
    const points = elevationGrid({ ...point, longitude: 179.999 });
    expect(points.every((p) => Math.abs(p.longitude) <= 180)).toBe(true);
    expect(() => terrainSamples(points, [])).toThrow();
    expect(() => terrainSamples(points, Array(97).fill(null))).toThrow();
    expect(() => elevationGrid({ ...point, latitude: 86 })).toThrow();
  });
});
function levels(cover: (number | null)[]) {
  const data: Record<string, unknown> = { time: [2000], surface_pressure: [850] };
  cover.forEach((v, i) => {
    const p = 850 - i * 50;
    data["cloud_cover_" + p + "hPa"] = [v];
    data["geopotential_height_" + p + "hPa"] = [1500 + 500 * i];
  });
  return cloudColumn(data, 0, 1400);
}
describe("pressure-level cloud deck", () => {
  it("brackets the first contiguous deck above ground", () => {
    expect(levels([0, 50, 100, 49, 100])).toEqual({
      time: 2000000,
      bottom: 1750,
      top: 2750,
      state: "cloud",
    });
    expect(levels([99, 0])).toMatchObject({ bottom: null, top: 1750 });
  });
  it("does not draw through missing data or invent an upper boundary", () => {
    expect(levels([0, 75, null, 0])).toMatchObject({ top: null, state: "missing" });
    expect(levels([0, ...Array(10).fill(100)])).toMatchObject({
      bottom: 1750,
      top: null,
      state: "open",
    });
    expect(levels(Array(9).fill(0))).toMatchObject({ top: null, state: "clear" });
  });
});
describe("mountain profile route", () => {
  it("validates coordinates and honours the disabled provider before making requests", async () => {
    const app = Fastify();
    registerMapRoutes(app, { env: { NODE_ENV: "test" } });
    try {
      const bad = await app.inject({
        method: "POST",
        url: "/maps/profile",
        payload: { ...point, latitude: 91 },
      });
      expect(bad.statusCode).toBe(400);
      const disabled = await app.inject({ method: "POST", url: "/maps/profile", payload: point });
      expect(disabled.statusCode).toBe(503);
      expect(disabled.headers["cache-control"]).toBe("private, no-store");
    } finally {
      await app.close();
    }
  });
  it("retains the actual profile when the pressure forecast is unavailable", async () => {
    const app = Fastify();
    registerMapRoutes(app, { env: { NODE_ENV: "development", OPEN_METEO_ENABLED: "true" } });
    const get = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ elevation: Array(97).fill(800) }))
      .mockRejectedValueOnce(new Error("offline"));
    vi.stubGlobal("fetch", get);
    try {
      const response = await app.inject({ method: "POST", url: "/maps/profile", payload: point });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ profile: Array(25).fill(800), columns: [] });
      expect(get).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
      await app.close();
    }
  });
});
