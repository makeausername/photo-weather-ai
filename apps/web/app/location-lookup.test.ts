import { describe, it, expect } from "vitest";
import { browserPlaces, ranking } from "../components/location-lookup";
import { parsePoint, provinces, distanceLabel, terrainAdvice } from "../components/position-tools";
import { mapPoint } from "../components/map-locations";

describe("photography location confirmation", () => {
  it("validates official coordinates, de-duplicates and demotes entrances", () => {
    const items = browserPlaces({
      places: [
        { name: "山门", lonlat: "111.01 33.2" },
        { name: "山门", lonlat: "111.01,33.2" },
        { name: "观景台", lonlat: "111.02，33.4" },
        { name: "反序", lonlat: "33,111" },
      ],
    });
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      longitudeWgs84: 111.01,
      latitudeWgs84: 33.2,
      isVerified: false,
    });
    expect(ranking("山", items[1]!)).toBeGreaterThan(ranking("山", items[0]!));
    expect(() => browserPlaces({ places: [{ name: "无效", lonlat: "0 0" }] })).toThrow();
    expect(new Set(provinces.map((p) => p.code)).size).toBe(34);
  });
  it("keeps explicit axis order and converts only declared systems", () => {
    const point = parsePoint("33.72084， 111.64365", "lat", "WGS84", "");
    expect(distanceLabel(point, parsePoint("111.64365 33.72084", "lng", "CGCS2000", ""))).toBe(
      "0 m",
    );
    expect(parsePoint("85,30", "lng", "WGS84", "").latitudeWgs84).toBe(30);
    expect(() => parsePoint("111,33", "lat", "WGS84", "")).toThrow();
    for (const pair of ["", "33,,111", "Infinity 34", "32，", "12 32 15", "0x20 42"])
      expect(() => parsePoint(pair, "lat", "WGS84", "")).toThrow();
    const { latitude, longitude } = mapPoint(point, "amap");
    const restored = parsePoint(latitude + "," + longitude, "lat", "GCJ-02", "");
    expect(restored.latitudeWgs84).toBeCloseTo(point.latitudeWgs84, 4);
    expect(restored.longitudeWgs84).toBeCloseTo(point.longitudeWgs84, 4);
    const bd = parsePoint("116.410369 39.921336", "lng", "BD-09", "");
    expect(bd.latitudeWgs84).toBeCloseTo(39.914, 2);
    expect(bd.longitudeWgs84).toBeCloseTo(116.398, 2);
  });
  it("warns separately for low terrain, steep slopes and missing horizons", () => {
    const sample = {
      low: 400,
      high: 1700,
      nearRelief: 102,
      elevation: 600,
      rays: 359,
      ridgeBearing: 205,
      dataset: "dem",
    };
    expect(terrainAdvice(sample)).toMatch(/山脚.*陡峭.*缺少/);
    expect(terrainAdvice({ ...sample, elevation: 1650, nearRelief: 26, rays: 360 })).toBe("");
  });
});
