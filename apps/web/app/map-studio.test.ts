import { expect, it } from "vitest";
import { createPhotoDay } from "@photo-weather/astro";
import { sampleAt, projectSky, ridgeAt, ridgePaths } from "../components/map-geometry";
const grid = Array.from({ length: 9 }, (_, i) => ({
  low: i * 10,
  speed: 4,
  direction: i % 2 ? 359 : 1,
  temperature: -i,
}));
it("interpolates wind vectors across north, not the compass angles", () => {
  const v = sampleAt(grid, 0.5, 0, "low");
  expect(v?.value).toBe(5);
  expect(v?.wind?.x).toBeCloseTo(0);
  expect(v?.wind?.y).toBeCloseTo(4);
  expect(sampleAt(grid, 2, 2, "temperature")?.value).toBe(-8);
  expect(
    sampleAt(
      grid.map((p) => ({ ...p, direction: 90 })),
      1,
      1,
      "speed",
    )?.wind?.x,
  ).toBeCloseTo(-4);
});
it("does not paint past boundaries or fill a missing cell with zero", () => {
  expect(sampleAt(grid, -0.01, 0, "speed")).toBeNull();
  const missing = [{ ...grid[0]!, low: null, direction: null }, ...grid.slice(1)];
  expect(sampleAt(missing, 0.5, 0, "low")).toBeNull();
  expect(sampleAt(missing, 0.5, 0, "temperature")?.wind).toBeNull();
  expect(sampleAt(missing, 1, 0, "low")?.value).toBe(10);
});
it("projects rectilinear frames around true north and preserves terrain gaps", () => {
  const center = { altitude: 0, azimuth: 0 };
  expect(projectSky(center, center, 35)).toEqual({ x: 180, y: 120 });
  expect(projectSky({ ...center, azimuth: 180 }, center, 24)).toBeNull();
  expect(
    projectSky({ ...center, azimuth: (Math.atan(18 / 50) * 180) / Math.PI }, center, 50)?.x,
  ).toBeCloseTo(360);
  const ridge: (number | null)[] = Array(360).fill(2);
  ridge[359] = 4;
  expect(ridgeAt(ridge, -0.5)).toBeCloseTo(3);
  expect(ridgePaths(ridge, center, 35)).toHaveLength(1);
  ridge[0] = null;
  expect(ridgeAt(ridge, 359.9)).toBeNull();
  expect(ridgePaths(ridge, center, 35)).toHaveLength(2);
  expect(ridgePaths(undefined, center, 35)).toHaveLength(0);
});
it("uses the station's civil day even when the browser is in another timezone", () => {
  const day = createPhotoDay({
    latitudeWgs84: 33.72084,
    longitudeWgs84: 111.64365,
    date: "2026-12-21",
    timezone: "Asia/Shanghai",
  });
  expect(day.start).toBe(Date.parse("2026-12-20T16:00:00Z"));
  expect(day.end - day.start).toBe(86400000);
  const sun = day.at(Date.parse("2026-12-21T17:28:00+08:00")).sun;
  expect(sun.azimuth).toBeCloseTo(242, 0);
  expect(Math.abs(sun.altitude)).toBeLessThan(1);
});
