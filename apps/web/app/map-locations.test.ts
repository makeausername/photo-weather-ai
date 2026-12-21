import { describe, it, expect } from "vitest";
import { groupNearbyPins, locationFromMap, mapPoint } from "../components/map-locations";
import { tiandituTiles } from "../lib/map-config";
import {
  parseRecentSelectedLocation,
  serializeRecentSelectedLocation,
} from "../components/selected-location";

describe("geographic map selection", () => {
  it("uses geographic positions without applying a GCJ offset to Tianditu", () => {
    const click = { latitude: 33.72084, longitude: 111.64365 };
    const place = locationFromMap(click, "tianditu");
    expect(mapPoint(place, "tianditu").longitude).toBeCloseTo(click.longitude, 8);
    expect(place.latitudeWgs84).toBe(click.latitude);
    expect(place.originalSource).toBe("tianditu");
    for (const layer of ["vec", "cva"] as const) {
      const url = tiandituTiles(layer, "test&key");
      expect(url).toContain("/" + layer + "_w/wmts");
      expect(url).toContain("TILEMATRIX={z}&TILEROW={y}&TILECOL={x}&tk=test%26key");
    }
  });
  it.each(["amap", "tianditu"] as const)(
    "keeps positions without caching %s place data",
    (source) => {
      const place = {
        ...locationFromMap({ latitude: 30, longitude: 110 }, source),
        name: "privateName",
        id: "poiKey",
        city: "cityName",
      };
      expect(serializeRecentSelectedLocation(place)).not.toMatch(
        /privateName|poiKey|cityName|Gcj02/,
      );
      const restored = parseRecentSelectedLocation(JSON.stringify(place));
      expect(restored?.latitudeWgs84).toBe(place.latitudeWgs84);
      expect(restored?.city).toBeUndefined();
      expect(restored?.name).not.toBe(place.name);
    },
  );
  it("converts Amap clicks back to weather WGS84 coordinates within 5 metres", () => {
    const location = locationFromMap({ latitude: 33.7852, longitude: 111.6402 }, "osm");
    const gcj = mapPoint(location, "amap");
    expect(Math.abs(gcj.longitude - location.longitudeWgs84)).toBeGreaterThan(0.001);
    const roundTrip = locationFromMap(gcj, "amap");
    expect(Math.abs(roundTrip.latitudeWgs84 - location.latitudeWgs84)).toBeLessThan(0.000045);
    expect(Math.abs(roundTrip.longitudeWgs84 - location.longitudeWgs84)).toBeLessThan(0.000045);
    expect(roundTrip.longitudeGcj02).toBeCloseTo(gcj.longitude, 10);
  });
  it("keeps international coordinates unchanged and normalizes wrapped longitudes", () => {
    const paris = locationFromMap({ latitude: 48.85, longitude: 2.35 }, "amap");
    expect(paris.latitudeWgs84).toBe(48.85);
    expect(paris.longitudeWgs84).toBeCloseTo(2.35);
    expect(locationFromMap({ latitude: 0, longitude: 181 }, "osm").longitudeWgs84).toBe(-179);
  });
  it("groups overlapping pins in screen pixels and separates them when zoomed", () => {
    const points = [
      { x: 10, y: 10 },
      { x: 30, y: 10 },
      { x: 150, y: 10 },
    ];
    expect(groupNearbyPins(points, (p) => p).map((g) => g.members.length)).toEqual([2, 1]);
    expect(groupNearbyPins(points, (p) => ({ x: p.x * 3, y: p.y * 3 }))).toHaveLength(3);
  });
});
