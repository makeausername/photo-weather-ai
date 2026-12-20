import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { ProfessionalHourlyDataPoint as Hour } from "@photo-weather/shared";
import {
  createNightSky,
  minute,
  nearestHour,
  nightBounds,
  skyConditions,
  startTime,
} from "../components/sky-view/night";
import { parseCatalog } from "../components/sky-view/catalog";
import { cameraScale } from "../components/sky-view/renderer";

const site = {
  latitudeWgs84: 33.7852,
  longitudeWgs84: 111.6402,
  elevationMeters: 2190,
  timezone: "Asia/Shanghai",
};
const night = createNightSky({ ...site, date: "2026-07-15" });
const hour = (fields: Partial<Hour>) => fields as Hour;

describe("observing night", () => {
  it("uses the WGS84 observer and follows the Galactic Center through midnight", () => {
    const a = night.at(Date.parse("2026-07-15T23:00:00+08:00"));
    const b = night.at(Date.parse("2026-07-16T01:00:00+08:00"));
    expect(a.center.azimuth).toBeCloseTo(183.22, 1);
    expect(a.center.altitude).toBeCloseTo(27.15, 1);
    expect(a.moon.altitude).toBeLessThan(0);
    expect(a.sun.altitude).toBeLessThan(-18);
    expect(a.illumination).toBeLessThan(0.05);
    expect(b.center.azimuth).toBeCloseTo(210.71, 1);
    expect(a.rotation).toHaveLength(9);
    expect(nightBounds(night).from).toBeLessThan(startTime(night));
    expect(startTime(night)).toBeLessThan(nightBounds(night).to);
  });
  it("does not invent a summer view in winter", () => {
    const winter = createNightSky({ ...site, date: "2026-12-19" });
    expect(winter.at(startTime(winter)).center.altitude).toBeLessThan(0);
  });
  it("keeps both repeated hours when clocks fall back", () => {
    const dst = createNightSky({
      latitudeWgs84: 40.7,
      longitudeWgs84: -74,
      timezone: "America/New_York",
      date: "2026-10-31",
    });
    expect(dst.end - dst.start).toBe(25 * 60 * minute);
  });
  it("can still plan during polar day", () => {
    const polar = createNightSky({ ...site, date: "2026-06-22", latitudeWgs84: 85 });
    expect(nightBounds(polar).polarDay).toBe(true);
    expect(Number.isFinite(startTime(polar))).toBe(true);
  });
  it("never reuses an hourly forecast across gaps or after coverage ends", () => {
    const rows = [
      hour({ time: "2026-07-15T23:00:00+08:00" }),
      hour({ time: "2026-07-16T01:00:00+08:00" }),
    ];
    expect(nearestHour(rows, Date.parse("2026-07-16T00:00:00+08:00"))).toBeUndefined();
    expect(nearestHour(rows, Date.parse("2026-07-16T00:45:00+08:00"))).toBe(rows[1]);
    expect(nearestHour(rows, Date.parse(rows[1]!.time) + 31 * minute)).toBeUndefined();
  });
  it("distinguishes missing, clear, partial, and layered observations", () => {
    expect(skyConditions().available).toBe(false);
    expect(skyConditions(hour({ cloudTotalPercent: 0 })).cover).toBe(0);
    expect(
      skyConditions(
        hour({ cloudLayerBasis: "partial_layers", cloudTotalPercent: 75, cloudLowPercent: 5 }),
      ).cover,
    ).toBe(0.75);
    const layer = hour({
      cloudLayerBasis: "explicit_layers",
      cloudLowPercent: 0,
      cloudMidPercent: 0,
      cloudHighPercent: 100,
    });
    expect(skyConditions(layer).cover).toBeCloseTo(0.45);
    expect(skyConditions({ ...layer, cloudLowPercent: 100 }).cover).toBe(1);
    expect(skyConditions(hour({ visibilityMeters: 1500 })).mist).toBeGreaterThan(
      skyConditions(hour({ visibilityMeters: 22000 })).mist!,
    );
  });
  it("has a real HYG catalog with valid constellation indices", () => {
    const buf = readFileSync(new URL("../public/sky/stars.v2.bin", import.meta.url));
    const figures = JSON.parse(
      readFileSync(new URL("../public/sky/constellations.v1.json", import.meta.url), "utf8"),
    );
    const c = parseCatalog(Uint8Array.from(buf).buffer, figures);
    expect(c.stars).toHaveLength(12000);
    expect(c.stars[0]?.name).toBe("天狼星");
    expect(c.lines.flat().every((i) => Boolean(c.vertices[i]))).toBe(true);
    expect(figures.constellations).toHaveLength(88);
  });
  it("fits both camera orientations on narrow screens", () => {
    for (const lens of [14, 24, 35, 50])
      for (const portrait of [true, false]) {
        const { p, alt } = cameraScale(288, 390, {
          az: 180,
          alt: 65,
          lens,
          portrait,
          follow: false,
          rule: true,
          names: true,
          lines: false,
          path: true,
          ridge: true,
        });
        const top = (Math.atan((portrait ? 18 : 12) / lens) * 180) / Math.PI;
        expect(top * p).toBeLessThan(120);
        expect(top + alt).toBeLessThan(90);
      }
  });
});
