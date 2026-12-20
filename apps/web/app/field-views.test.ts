import {
  selectedLocationFromSearchResult,
  buildForecastRequestPayload,
} from "../components/selected-location";
import { locationFromMap, mapPoint } from "../components/map-locations";
import { describe, it, expect } from "vitest";
import { ticks, percent, trace, metric } from "../components/field-timeline";
import { columnAt } from "../components/mountain-panel";
import { presetLocations, parseLocalLibrary } from "../components/free-weather-data";
describe("forecast field views", () => {
  it("centres a single forecast hour and leaves breaks for missing observations", () => {
    expect(ticks(0)).toEqual([]);
    expect(ticks(1)).toEqual([0]);
    expect(percent(0, 1)).toBe(50);
    expect(ticks(24)).toEqual([0, 6, 12, 17, 23]);
    expect(trace([0, null, -2], (v) => v).trim()).toBe("M0 0 M100 -2");
    expect(metric(0, "%")).toBe("0%");
    expect(metric(null, "%")).toBe("—");
  });
  it("matches absolute pressure timestamps across midnight and avoids bridging gaps", () => {
    const time = Date.parse("2026-12-22T17:00:00Z");
    const column = { time, bottom: null, top: 1700, state: "cloud" as const };
    expect(columnAt([column], Date.parse("2026-12-23T01:00:00+08:00"))).toEqual(column);
    expect(columnAt([column], time + 3600000)).toBeUndefined();
  });
  it("refreshes only preset coordinates, preserving custom locations of the same name", () => {
    const saved = { ...presetLocations[0], latitudeWgs84: 33.7852, elevationMeters: 2190 };
    const custom = { ...saved, originalSource: "manual" };
    const { recent, favorites } = parseLocalLibrary(
      JSON.stringify({ recent: [saved], favorites: [custom] }),
    );
    expect(recent[0]).toEqual(presetLocations[0]);
    expect(favorites[0]).toMatchObject({ latitudeWgs84: 33.7852, elevationMeters: 2190 });
  });
});
describe("location provenance", () => {
  it("identifies AMap and Open-Meteo without treating geocoder metadata as a manual elevation", () => {
    const base = {
      name: "测试",
      id: "test",
      address: null,
      province: null,
      city: null,
      district: null,
      latitudeGcj02: 30.002,
      longitudeGcj02: 110.002,
      latitudeWgs84: 30,
      longitudeWgs84: 110,
      elevation: 1600,
      isVerified: false,
    };
    expect(selectedLocationFromSearchResult({ ...base, source: "amap" })).toMatchObject({
      coordinateSource: "高德地图",
      elevationMeters: null,
    });
    expect(selectedLocationFromSearchResult({ ...base, source: "open_meteo" })).toMatchObject({
      coordinateSource: "Open-Meteo 地点坐标",
      elevationSource: "provider_metadata",
    });
  });
  it("converts the OSM point once, preserving WGS84 through the forecast and map", () => {
    const place = locationFromMap({ latitude: 31.2304, longitude: 121.4737 }, "osm");
    const converted = mapPoint(place, "amap");
    const payload = buildForecastRequestPayload(place, "72h", "general");
    expect(payload.latitudeGcj02).toBe(converted.latitude);
    expect(payload.longitudeGcj02).toBe(converted.longitude);
    expect(payload.latitudeWgs84).toBe(31.2304);
    expect(payload.longitudeWgs84).toBeCloseTo(121.4737, 6);
  });
});
