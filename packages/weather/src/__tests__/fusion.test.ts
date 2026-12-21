import { normalizeOpenMeteoHourlyIntervals } from "../open-meteo-hourly-intervals.js";
import { describe, expect, it } from "vitest";
import type { NormalizedHourlyWeather } from "@photo-weather/shared";
import {
  fuseWeatherSources,
  openMeteoForecastCloudLayerProviderName,
  openMeteoIconCloudLayerProviderName,
  targetPriorityFields,
  type WeatherDataBundle,
  type WeatherSourceSummary,
} from "../index";

const coordinates = {
  latitude: 30.1328,
  longitude: 118.1718,
  system: "wgs84",
} as const;

describe("coherent hourly wind", () => {
  it("keeps the winning wind model and distinct reasons through family fusion", () => {
    const h = fuse(
      bundle(
        "open_meteo",
        "云层分层辅助",
        hour({ windSpeed: 3, windDirection: 355, windGust: 6 }),
        { modelName: "icon_global" },
      ),
      bundle(
        "open_meteo",
        "云层分层补全",
        hour({ windSpeed: 8, windDirection: 175, windGust: 15 }),
        { modelName: "gfs_global" },
      ),
      bundle("qweather", "和风天气", hour({ providerCode: "qweather", windSpeed: 9, windGust: 1 })),
    ).fusedHourly[0]!;
    expect(h.windSource).toBe(
      h.windSpeed === 3 ? "Open-Meteo · ICON Global" : "Open-Meteo · GFS Global",
    );
    expect(h.windConflictReasons).toEqual(
      expect.arrayContaining([
        "风向相差至少 90°",
        "风速相差至少 4 m/s",
        "阵风相差至少 6 m/s",
        "已剔除低于风速的阵风",
      ]),
    );
  });
  it.each([
    ["best_match", "Open-Meteo · 自动匹配"],
    ["unknown", "Open-Meteo"],
    ["ecmwf_ifs025", "Open-Meteo · ECMWF IFS 0.25°"],
  ])("does not guess the model for %s", (modelName, expected) => {
    const h = fuse(bundle("open_meteo", "云层分层补全", hour(), { modelName })).fusedHourly[0]!;
    expect(h.windSource).toBe(expected);
    expect(h.windConflictReasons).toBeUndefined();
  });
  it("aligns equivalent UTC and China timestamps without combining adjacent hours", () => {
    const result = fuse(
      bundle(
        "qweather",
        "和风天气",
        hour({ windSpeed: 6.9, windGust: null, providerCode: "qweather" }),
      ),
      bundle(
        "open_meteo",
        "Open-Meteo",
        hour({ time: "2026-05-21T22:00:00Z", windSpeed: 1.84, windGust: 5.1, windDirection: 139 }),
      ),
    );
    expect(result.fusedHourly).toHaveLength(1);
    expect(result.fusedHourly[0]).toMatchObject({
      time: "2026-05-22T06:00:00+08:00",
      windSpeed: 1.84,
      windGust: 5.1,
      windDirection: 139,
    });
  });
  it("retains the normalized preceding-hour gust through both fusion passes", () => {
    const [row] = normalizeOpenMeteoHourlyIntervals([
      hour({ windGust: 9 }),
      hour({ time: "2026-05-22T07:00:00+08:00", windGust: 5.8 }),
    ]);
    const h = fuse(bundle("open_meteo", "Open-Meteo", row!)).fusedHourly[0]!;
    expect(h.windGust).toBe(5.8);
    expect(h.fieldMetadata?.windGust?.sourceValidTime).toBe("2026-05-22T07:00:00+08:00");
  });
  function fuse(...providerBundles: WeatherDataBundle[]) {
    return fuseWeatherSources({
      providerBundles,
      target: "general",
      location: { coordinates },
      forecastStart: "2026-05-22T00:00:00+08:00",
      forecastEnd: "2026-05-23T00:00:00+08:00",
    });
  }
  it.each([3.7, 6.4])("never combines 6.9 m/s with a lower %s m/s gust", (gust) => {
    const result = fuse(
      bundle(
        "qweather",
        "和风天气",
        hour({ windSpeed: 6.9, windGust: gust, windDirection: 68, providerCode: "qweather" }),
      ),
      bundle(
        "open_meteo",
        "Open-Meteo",
        hour({ windSpeed: 1.84, windGust: 5.1, windDirection: 139 }),
      ),
    );
    const h = result.fusedHourly[0]!;
    expect(h).toMatchObject({
      windSpeed: 1.84,
      windGust: 5.1,
      windDirection: 139,
      windConflict: true,
    });
    expect(result.current?.windGust).toBe(5.1);
    expect(result.conflictFlags.some((flag) => flag.field === "windSpeed")).toBe(true);
    for (const key of ["windSpeed", "windGust", "windDirection"])
      expect(h.fieldMetadata?.[key]?.providerCode).toBe("open_meteo");
  });
  it("leaves rejected gusts missing instead of inventing a minimum or borrowing a different time", () => {
    const result = fuse(
      bundle("qweather", "和风天气", hour({ windSpeed: 6.9, windGust: 3.7 })),
      bundle("open_meteo", "Open-Meteo", hour({ time: "2026-05-22T07:00:00+08:00", windGust: 10 })),
    );
    expect(result.fusedHourly[0]?.windGust).toBeNull();
    expect(result.fusedHourly[0]?.missingFields).toContain("windGust");
    expect(result.current?.windGust).toBeNull();
    expect(result.fusedHourly[1]?.windGust).toBe(10);
  });
  it("rejects metadata from a different valid time and keeps calm zero", () => {
    const r = fuse(
      bundle(
        "open_meteo",
        "Open-Meteo",
        hour({
          windSpeed: 0,
          windDirection: null,
          windGust: 4,
          fieldMetadata: {
            windGust: {
              estimated: false,
              providerCode: "open_meteo",
              sourceValidTime: "2026-05-22T09:00:00+08:00",
            },
          },
        }),
      ),
    );
    expect(r.fusedHourly[0]).toMatchObject({ windSpeed: 0, windDirection: null, windGust: null });
  });
  it("keeps a single actual model and recognizes wraparound bearings", () => {
    const a = bundle(
      "open_meteo",
      "Open-Meteo",
      hour({ windSpeed: 4, windGust: 6, windDirection: 359 }),
      { providerId: "a", modelName: "a" },
    );
    const b = bundle(
      "open_meteo",
      "Open-Meteo",
      hour({ windSpeed: 3, windGust: 5, windDirection: 1 }),
      { providerId: "b", modelName: "b" },
    );
    const h = fuse(a, b).fusedHourly[0]!;
    expect(h.windConflict).toBe(false);
    expect([
      [4, 6, 359],
      [3, 5, 1],
    ]).toContainEqual([h.windSpeed, h.windGust, h.windDirection]);
    expect(h.fieldMetadata?.windDirection?.modelName).toBe(h.fieldMetadata?.windSpeed?.modelName);
  });
});

describe("weather source fusion", () => {
  it.each([3, 9, 379, 1542, 1620, 1860, 3605])(
    "selects thermodynamics at the actual viewpoint (%i m)",
    (elevation) => {
      const result = fuseWeatherSources({
        providerBundles: [
          bundle(
            "qweather",
            "QWeather",
            hour({
              providerCode: "qweather",
              temperature: 28,
              humidity: 60,
              providerElevationMeters: undefined,
            }),
          ),
          bundle(
            "open_meteo",
            "Open-Meteo",
            hour({
              temperature: 4,
              humidity: 95,
              dewPoint: 3.3,
              providerElevationMeters: elevation,
            }),
          ),
          bundle(
            "meteoblue",
            "meteoblue",
            hour({
              providerCode: "meteoblue",
              temperature: 5,
              humidity: 94,
              dewPoint: 4.1,
              providerElevationMeters: elevation,
            }),
          ),
        ],
        selectedSpotElevationMeters: elevation,
        target: "general",
        location: { coordinates },
        forecastStart: "2026-05-22T00:00:00+08:00",
        forecastEnd: "2026-05-23T00:00:00+08:00",
      });
      const h = result.fusedHourly[0]!;
      if (elevation >= 800) {
        expect(h.temperature).toBeLessThanOrEqual(5);
        expect(h.humidity).toBeGreaterThanOrEqual(94);
        expect(h.providerElevationMeters).toBe(elevation);
        expect(h.dewPointSpread).toBeLessThan(1);
        expect(
          result.summary.multiSourceAgreementContext?.fieldDisagreements.find(
            (f) => f.field === "temperature",
          )?.range,
        ).toBe(1);
        expect(result.summary.multiSourceAgreementContext?.professionalSummaryZh).toContain("24°C");
      } else expect(h.temperature).toBe(28);
    },
  );

  it.each(["general", "cloud_sea", "astro", "glow"] as const)(
    "does not invent a conflicting cloud column for %s",
    (target) => {
      const result = fuseWeatherSources({
        providerBundles: [
          bundle(
            "qweather",
            "QWeather",
            hour({
              providerCode: "qweather",
              cloudTotal: 0,
              cloudLow: null,
              cloudMid: null,
              cloudHigh: null,
            }),
          ),
          ...[20, 100].map((cover, i) =>
            bundle(
              "open_meteo",
              "Open-Meteo",
              hour({ cloudTotal: cover, cloudLow: cover, cloudMid: 0, cloudHigh: 0 }),
              { providerId: `model-${i}`, modelName: `model-${i}` },
            ),
          ),
        ],
        target,
        location: { coordinates },
        forecastStart: "2026-05-22T00:00:00+08:00",
        forecastEnd: "2026-05-23T00:00:00+08:00",
      });
      expect(result.fusedHourly[0]).toMatchObject({
        cloudTotal: 60,
        cloudLow: 60,
        cloudMid: 0,
        cloudHigh: 0,
      });
      expect(result.fusedHourly[0]?.fieldMetadata?.cloudLow).toMatchObject({
        minValue: 20,
        maxValue: 100,
        spread: 80,
      });
      expect(result.conflictFlags.length).toBeGreaterThan(0);
    },
  );

  it("keeps thermodynamics at one source elevation and clears replaced estimates", () => {
    const result = fuseWeatherSources({
      providerBundles: [
        bundle(
          "qweather",
          "QWeather",
          hour({
            providerCode: "qweather",
            temperature: 27,
            humidity: 90,
            dewPoint: null,
            dewPointSpread: 13,
            cloudLow: null,
            cloudMid: null,
            cloudHigh: null,
            providerElevationMeters: 100,
            missingFields: ["dewPoint", "cloudLow", "cloudMid", "cloudHigh"],
            estimatedFields: ["cloudLow"],
          }),
        ),
        bundle(
          "open_meteo",
          "Open-Meteo",
          hour({
            temperature: 15,
            humidity: 99,
            dewPoint: 14.8,
            dewPointSpread: 0.2,
            cloudLow: 100,
            providerElevationMeters: 1860,
          }),
        ),
      ],
      target: "cloud_sea",
      location: { coordinates },
      forecastStart: "2026-05-22T00:00:00+08:00",
      forecastEnd: "2026-05-23T00:00:00+08:00",
    });
    const fused = result.fusedHourly[0]!;
    expect(fused).toMatchObject({
      temperature: 27,
      humidity: 90,
      dewPoint: 25.2,
      dewPointSpread: 1.8,
      providerElevationMeters: 100,
      cloudLow: 100,
    });
    expect(fused.fieldMetadata?.dewPoint).toMatchObject({
      providerCode: "qweather",
      providerElevationMeters: 100,
      estimated: true,
    });
    expect(fused.estimatedFields).toContain("dewPoint");
    expect(fused.estimatedFields).not.toContain("cloudLow");
    expect(fused.missingFields).not.toContain("cloudLow");
    expect(result.confidenceByTarget.general).toBeLessThanOrEqual(0.49);
    expect(result.confidenceByTarget.astro).toBeLessThanOrEqual(0.49);
    expect(result.summary.missingDataNotes?.join(" ")).toContain("气温来源分歧");
  });
  it("increases confidence when two sources agree within thresholds", () => {
    const result = fuseWeatherSources({
      providerBundles: [
        bundle("qweather", "鍜岄澶╂皵", hour({ cloudTotal: 48, visibility: 22 })),
        bundle("open_meteo", "Open-Meteo", hour({ cloudTotal: 50, visibility: 23 })),
      ],
      target: "glow",
      location: { name: "generic mountain", coordinates },
      forecastStart: "2026-05-22T00:00:00+08:00",
      forecastEnd: "2026-05-23T00:00:00+08:00",
    });

    expect(result.conflictFlags).toHaveLength(0);
    expect(result.confidenceByField.cloudTotal).toBeGreaterThan(0.8);
    expect(result.confidenceByTarget.glow).toBeGreaterThan(0.75);
    expect(result.fusedHourly[0]?.cloudLow).toBe(20);
  });

  it("lowers confidence and records conflict flags when fields diverge", () => {
    const result = fuseWeatherSources({
      providerBundles: [
        bundle("qweather", "鍜岄澶╂皵", hour({ cloudTotal: 12, visibility: 28 })),
        bundle("open_meteo", "Open-Meteo", hour({ cloudTotal: 90, visibility: 4 })),
      ],
      target: "astro",
      location: { name: "generic mountain", coordinates },
      forecastStart: "2026-05-22T00:00:00+08:00",
      forecastEnd: "2026-05-23T00:00:00+08:00",
    });

    expect(result.conflictFlags.map((flag) => flag.field)).toEqual(
      expect.arrayContaining(["cloudTotal", "visibility"]),
    );
    expect(result.confidenceByField.cloudTotal).toBeLessThan(0.7);
    expect(result.confidenceByTarget.astro).toBeLessThan(0.75);
    expect(result.summary.multiSourceAgreementContext).toMatchObject({
      agreementLevel: "low",
      disagreementLevel: "high",
      shouldShowReviewWarning: true,
    });
    expect(result.summary.multiSourceAgreementContext?.fieldDisagreements).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: "cloudTotal", level: "high" }),
        expect.objectContaining({ field: "visibility", level: "high" }),
      ]),
    );
    expect(result.summary.conflictStatusZh).toContain("差异");
  });

  it("keeps precipitation probability nullable while using amount for rain confidence", () => {
    const result = fuseWeatherSources({
      providerBundles: [
        bundle(
          "qweather",
          "鍜岄澶╂皵",
          hour({
            providerCode: "qweather",
            precipitationProbability: null,
            precipitation: 12,
            precipitationAmountMm: 12,
            rainAmountMm: 12,
            missingFields: ["precipitationProbability"],
          }),
        ),
        bundle(
          "open_meteo",
          "Open-Meteo",
          hour({
            providerCode: "open_meteo",
            providerLabelZh: "Open-Meteo",
            precipitationProbability: null,
            precipitation: 10,
            precipitationAmountMm: 10,
            rainAmountMm: 10,
            missingFields: ["precipitationProbability"],
          }),
        ),
      ],
      target: "general",
      location: { name: "generic mountain", coordinates },
      forecastStart: "2026-05-22T00:00:00+08:00",
      forecastEnd: "2026-05-23T00:00:00+08:00",
    });

    expect(result.fusedHourly[0]?.precipitationProbability).toBeNull();
    expect(result.fusedHourly[0]?.precipitationAmountMm).toBe(12);
    expect(result.fusedHourly[0]?.fieldMetadata?.precipitationProbability).toMatchObject({
      value: null,
      missingReason: "provider_field_missing",
    });
    expect(result.fusedHourly[0]?.fieldMetadata?.precipitationAmountMm).toMatchObject({
      value: 12,
      providerCode: "multi_model",
      consensusStrategy: "upper_percentile",
      minValue: 10,
      maxValue: 10,
      spread: 0,
      estimated: false,
    });
    expect(result.confidenceByField.precipitation).toBeGreaterThanOrEqual(0.6);
    expect(result.confidenceByTarget.general).toBeGreaterThanOrEqual(0.55);
  });

  it("keeps a complete cloud column instead of mixing a total-only source", () => {
    const result = fuseWeatherSources({
      providerBundles: [
        bundle(
          "qweather",
          "閸滃矂顥撴径鈺傜毜",
          hour({
            providerCode: "qweather",
            cloudTotal: 88,
            cloudLow: null,
            cloudMid: null,
            cloudHigh: null,
            missingFields: ["cloudLow", "cloudMid", "cloudHigh"],
          }),
        ),
        bundle(
          "open_meteo",
          "浜戝眰鍒嗗眰杈呭姪",
          hour({
            providerCode: "open_meteo",
            providerLabelZh: "浜戝眰鍒嗗眰杈呭姪",
            cloudTotal: 55,
            cloudLow: 24,
            cloudMid: 38,
            cloudHigh: 48,
          }),
        ),
      ],
      target: "cloud_sea",
      location: { name: "generic mountain", coordinates },
      forecastStart: "2026-05-22T00:00:00+08:00",
      forecastEnd: "2026-05-23T00:00:00+08:00",
    });

    expect(result.fusedHourly[0]).toMatchObject({
      cloudTotal: 55,
      cloudLow: 24,
      cloudMid: 38,
      cloudHigh: 48,
    });
    expect(result.fusedHourly[0]?.fieldMetadata?.cloudTotal).toMatchObject({
      providerCode: "open_meteo",
      value: 55,
      estimated: false,
    });
    for (const field of ["cloudLow", "cloudMid", "cloudHigh"] as const) {
      expect(result.fusedHourly[0]?.fieldMetadata?.[field]).toMatchObject({
        providerCode: "open_meteo",
        estimated: false,
      });
    }
    expect(result.summary.cloudLayerCoverage?.fieldCoverageSummary).toMatchObject({
      totalHours: 1,
      cloudLowCoverage: 1,
      cloudMidCoverage: 1,
      cloudHighCoverage: 1,
    });
    expect(result.summary.cloudLayerCoverage?.missingFieldSummary).not.toEqual(
      expect.arrayContaining([expect.stringContaining("cloudLow")]),
    );
    expect(result.confidenceByField.cloudLow).toBeGreaterThan(0.45);
  });

  it("uses the complete fallback column when ICON has partial layers", () => {
    const result = fuseWeatherSources({
      providerBundles: [
        bundle(
          "open_meteo",
          "浜戝眰鍒嗗眰杈呭姪",
          hour({
            providerCode: "open_meteo",
            providerLabelZh: "浜戝眰鍒嗗眰杈呭姪",
            cloudTotal: 62,
            cloudLow: null,
            cloudMid: 36,
            cloudHigh: null,
            missingFields: ["cloudLow", "cloudHigh"],
          }),
          {
            providerId: openMeteoIconCloudLayerProviderName,
            modelFamily: "icon",
            modelName: "icon_global",
          },
        ),
        bundle(
          "open_meteo",
          "浜戝眰鍒嗗眰琛ュ叏",
          hour({
            providerCode: "open_meteo",
            providerLabelZh: "浜戝眰鍒嗗眰琛ュ叏",
            cloudTotal: 58,
            cloudLow: 22,
            cloudMid: 40,
            cloudHigh: 51,
          }),
          {
            providerId: openMeteoForecastCloudLayerProviderName,
            modelFamily: "best_match",
            modelName: "best_match",
          },
        ),
      ],
      target: "cloud_sea",
      location: { name: "generic mountain", coordinates },
      forecastStart: "2026-05-22T00:00:00+08:00",
      forecastEnd: "2026-05-23T00:00:00+08:00",
    });

    expect(result.fusedHourly[0]).toMatchObject({
      cloudTotal: 58,
      cloudLow: 22,
      cloudMid: 40,
      cloudHigh: 51,
    });
    for (const field of ["cloudTotal", "cloudLow", "cloudMid", "cloudHigh"] as const) {
      expect(result.fusedHourly[0]?.fieldMetadata?.[field]).toMatchObject({
        sourceId: openMeteoForecastCloudLayerProviderName,
        providerCode: "open_meteo",
      });
    }
    expect(result.summary.cloudLayerCoverage?.fieldCoverageSummary).toMatchObject({
      cloudLowCoverage: 1,
      cloudMidCoverage: 1,
      cloudHighCoverage: 1,
    });
  });

  it("keeps cloud quantiles consistent while lowering astro confidence on divergence", () => {
    const result = fuseWeatherSources({
      providerBundles: [
        bundle(
          "open_meteo",
          "云层分层补全",
          hour({
            providerCode: "open_meteo",
            providerLabelZh: "云层分层补全",
            cloudTotal: 18,
            cloudLow: 10,
            cloudMid: 14,
            cloudHigh: 22,
          }),
          {
            providerId: `${openMeteoForecastCloudLayerProviderName}:best_match`,
            modelFamily: "open_meteo",
            modelName: "best_match",
          },
        ),
        bundle(
          "open_meteo",
          "云层分层补全",
          hour({
            providerCode: "open_meteo",
            providerLabelZh: "云层分层补全",
            cloudTotal: 74,
            cloudLow: 82,
            cloudMid: 18,
            cloudHigh: 24,
          }),
          {
            providerId: `${openMeteoForecastCloudLayerProviderName}:ecmwf_ifs025`,
            modelFamily: "open_meteo",
            modelName: "ecmwf_ifs025",
          },
        ),
      ],
      target: "astro",
      location: { name: "generic mountain", coordinates },
      forecastStart: "2026-05-22T00:00:00+08:00",
      forecastEnd: "2026-05-23T00:00:00+08:00",
    });

    expect(result.fusedHourly[0]?.cloudLow).toBe(46);
    expect(result.fusedHourly[0]?.fieldMetadata?.cloudLow).toMatchObject({
      providerCode: "multi_model",
      modelCount: 2,
      providerCount: 1,
      minValue: 10,
      maxValue: 82,
      medianValue: 46,
      spread: 72,
      consensusStrategy: "median",
    });
    expect(result.conflictFlags.map((flag) => flag.field)).toEqual(
      expect.arrayContaining([
        "multi_model_cloud_total_spread",
        "multi_model_low_cloud_obstruction_spread",
      ]),
    );
    expect(
      result.summary.multiModelConsensusDiagnostics?.multiModelConfidencePenaltyByTarget.astro,
    ).toBeGreaterThan(0);
    expect(result.confidenceByTarget.astro).toBeLessThan(0.7);
  });

  it("keeps missing ICON layer values null instead of backfilling them from total cloud", () => {
    const result = fuseWeatherSources({
      providerBundles: [
        bundle(
          "qweather",
          "閸滃矂顥撴径鈺傜毜",
          hour({
            providerCode: "qweather",
            cloudTotal: 92,
            cloudLow: null,
            cloudMid: null,
            cloudHigh: null,
            missingFields: ["cloudLow", "cloudMid", "cloudHigh"],
          }),
        ),
        bundle(
          "open_meteo",
          "浜戝眰鍒嗗眰杈呭姪",
          hour({
            providerCode: "open_meteo",
            providerLabelZh: "浜戝眰鍒嗗眰杈呭姪",
            cloudTotal: 62,
            cloudLow: null,
            cloudMid: 36,
            cloudHigh: null,
            missingFields: ["cloudLow", "cloudHigh"],
          }),
        ),
      ],
      target: "cloud_sea",
      location: { name: "generic mountain", coordinates },
      forecastStart: "2026-05-22T00:00:00+08:00",
      forecastEnd: "2026-05-23T00:00:00+08:00",
    });

    expect(result.fusedHourly[0]).toMatchObject({
      cloudTotal: 77,
      cloudLow: null,
      cloudMid: 36,
      cloudHigh: null,
    });
    expect(result.fusedHourly[0]?.missingFields).toEqual(
      expect.arrayContaining(["cloudLow", "cloudHigh"]),
    );
    expect(result.fusedHourly[0]?.fieldMetadata?.cloudLow).toMatchObject({
      providerCode: "open_meteo",
      value: null,
      missingReason: "provider_field_missing",
    });
    expect(result.fusedHourly[0]?.fieldMetadata?.cloudTotal).toMatchObject({
      providerCode: "multi_model",
      modelCount: 1,
      minValue: 62,
      maxValue: 62,
      medianValue: 62,
      spread: 0,
    });
    expect(result.confidenceByField.cloudLow).toBeLessThanOrEqual(0.45);
    expect(result.summary.cloudLayerCoverage?.fieldCoverageSummary).toMatchObject({
      cloudLowCoverage: 0,
      cloudMidCoverage: 1,
      cloudHighCoverage: 0,
    });
  });

  it("keeps target-specific field priorities explicit", () => {
    expect(targetPriorityFields("cloud_sea")).toEqual(
      expect.arrayContaining([
        "humidity",
        "dewPointSpread",
        "cloudLow",
        "aerosolOpticalDepth550",
        "terrain.elevationDiff",
      ]),
    );
    expect(targetPriorityFields("glow")).toEqual(
      expect.arrayContaining([
        "cloudLow",
        "cloudMid",
        "cloudHigh",
        "aerosolOpticalDepth550",
        "pm25",
        "dust",
        "astro.twilight",
      ]),
    );
    expect(targetPriorityFields("astro")).toEqual(
      expect.arrayContaining([
        "cloudTotal",
        "visibility",
        "aerosolOpticalDepth550",
        "pm10",
        "astro.moonImpact",
        "lightPollution",
      ]),
    );
  });

  it("preserves auxiliary aerosol fields and lowers glow confidence for suppressed transparency", () => {
    const clean = fuseWeatherSources({
      providerBundles: [
        bundle("qweather", "閸滃矂顥撴径鈺傜毜", hour({ cloudTotal: 48, visibility: 22 })),
        bundle(
          "open_meteo",
          "Open-Meteo",
          hour({
            providerCode: "open_meteo",
            aerosolOpticalDepth550: 0.12,
            pm25: 16,
            pm10: 30,
            dust: 8,
            aerosolAvailability: "available",
            aerosolConfidence: "high",
          }),
        ),
      ],
      target: "glow",
      location: { name: "generic mountain", coordinates },
      forecastStart: "2026-05-22T00:00:00+08:00",
      forecastEnd: "2026-05-23T00:00:00+08:00",
    });
    const hazy = fuseWeatherSources({
      providerBundles: [
        bundle("qweather", "閸滃矂顥撴径鈺傜毜", hour({ cloudTotal: 48, visibility: 22 })),
        bundle(
          "open_meteo",
          "Open-Meteo",
          hour({
            providerCode: "open_meteo",
            aerosolOpticalDepth550: 0.72,
            pm25: 88,
            pm10: 180,
            dust: 130,
            aerosolAvailability: "available",
            aerosolConfidence: "high",
          }),
        ),
      ],
      target: "glow",
      location: { name: "generic mountain", coordinates },
      forecastStart: "2026-05-22T00:00:00+08:00",
      forecastEnd: "2026-05-23T00:00:00+08:00",
    });

    expect(hazy.fusedHourly[0]).toMatchObject({
      aerosolOpticalDepth550: 0.72,
      pm25: 88,
      pm10: 180,
      dust: 130,
      aerosolAvailability: "available",
    });
    expect(hazy.confidenceByTarget.glow).toBeLessThan(clean.confidenceByTarget.glow);
    expect(hazy.confidenceByTarget.astro).toBeLessThan(clean.confidenceByTarget.astro);
    expect(hazy.confidenceByTarget.cloud_sea).toBeGreaterThan(hazy.confidenceByTarget.glow);
    expect(hazy.summary.transparencyPenaltyByTarget?.glow).toBeGreaterThan(
      hazy.summary.transparencyPenaltyByTarget?.cloud_sea ?? 0,
    );
    expect(hazy.summary.aerosolDiagnostics).toMatchObject({
      aerosolHoursAvailable: 1,
      aerosolSuppressedHours: 1,
      aerosolPoorHours: 1,
      maxAerosolOpticalDepth550: 0.72,
      maxPm25: 88,
      maxPm10: 180,
      maxDust: 130,
    });
  });

  it("flags good visibility with poor aerosol transparency without exposing provider names in copy", () => {
    const result = fuseWeatherSources({
      providerBundles: [
        bundle("qweather", "閸滃矂顥撴径鈺傜毜", hour({ cloudTotal: 20, visibility: 26 })),
        bundle(
          "open_meteo",
          "Open-Meteo",
          hour({
            providerCode: "open_meteo",
            visibility: 25,
            aerosolOpticalDepth550: 0.7,
            pm25: 42,
            pm10: 96,
            dust: 40,
            aerosolAvailability: "available",
            aerosolConfidence: "high",
          }),
        ),
      ],
      target: "astro",
      location: { name: "generic mountain", coordinates },
      forecastStart: "2026-05-22T00:00:00+08:00",
      forecastEnd: "2026-05-23T00:00:00+08:00",
    });

    expect(result.conflictFlags.map((flag) => flag.field)).toEqual(
      expect.arrayContaining(["aerosolTransparency", "aerosolVisibilityMismatch"]),
    );
    expect(result.confidenceByTarget.astro).toBeLessThan(0.75);
    expect(result.summary.aerosolConflictFlagsCount).toBeGreaterThanOrEqual(2);
    for (const note of result.conflictFlags.map((flag) => flag.noteZh)) {
      expect(note).not.toMatch(/Open-Meteo|GFS|NOAA|CAMS|meteoblue|ECMWF|NCEP|閸滃矂顥撴径鈺傜毜/i);
    }
  });

  it("keeps no-aerosol fusion behavior stable", () => {
    const result = fuseWeatherSources({
      providerBundles: [
        bundle("qweather", "閸滃矂顥撴径鈺傜毜", hour({ cloudTotal: 48, visibility: 22 })),
        bundle("open_meteo", "Open-Meteo", hour({ cloudTotal: 50, visibility: 23 })),
      ],
      target: "general",
      location: { name: "generic mountain", coordinates },
      forecastStart: "2026-05-22T00:00:00+08:00",
      forecastEnd: "2026-05-23T00:00:00+08:00",
    });

    expect(result.conflictFlags).toHaveLength(0);
    expect(result.summary.aerosolDiagnostics).toMatchObject({
      aerosolHoursAvailable: 0,
      aerosolSuppressedHours: 0,
      aerosolPoorHours: 0,
      maxAerosolOpticalDepth550: null,
    });
    expect(result.summary.transparencyPenaltyByTarget).toMatchObject({
      cloud_sea: 0,
      glow: 0,
      astro: 0,
      general: 0,
    });
    expect(result.confidenceByTarget.general).toBeGreaterThanOrEqual(0.55);
  });

  it("counts Open-Meteo models as one cross-provider family vote", () => {
    const openMeteo = [10, 50, 90].map((cloudTotal, index) =>
      bundle("open_meteo", "Open-Meteo", hour({ providerCode: "open_meteo", cloudTotal }), {
        providerId: `${openMeteoForecastCloudLayerProviderName}:model_${index}`,
        sourceFamily: "open_meteo",
        modelName: `model_${index}`,
      }),
    );
    const result = fuseWeatherSources({
      providerBundles: [
        bundle("qweather", "QWeather", hour({ providerCode: "qweather", cloudTotal: 50 })),
        bundle("meteoblue", "meteoblue", hour({ providerCode: "meteoblue", cloudTotal: 50 })),
        ...openMeteo,
      ],
      target: "general",
      location: { coordinates },
      forecastStart: "2026-05-22T00:00:00+08:00",
      forecastEnd: "2026-05-23T00:00:00+08:00",
    });

    expect(result.fusedHourly[0]?.fieldMetadata?.cloudTotal).toMatchObject({
      providerCount: 3,
      modelCount: 3,
      minValue: 10,
      maxValue: 90,
      medianValue: 50,
      spread: 80,
    });
    expect(result.summary).toMatchObject({ providerFamilyCount: 3, modelCount: 3 });
    expect(
      result.sourceSummaries.filter((summary) => summary.providerCode === "open_meteo"),
    ).toHaveLength(3);
    expect(result.sourceSummaries.map((summary) => summary.providerCode)).toEqual(
      expect.arrayContaining(["qweather", "meteoblue", "open_meteo"]),
    );
  });

  it("reports Open-Meteo internal spread only as multi-model disagreement", () => {
    const result = fuseWeatherSources({
      providerBundles: [
        bundle("qweather", "QWeather", hour({ providerCode: "qweather", cloudTotal: 50 })),
        bundle("meteoblue", "meteoblue", hour({ providerCode: "meteoblue", cloudTotal: 50 })),
        bundle("open_meteo", "Open-Meteo", hour({ providerCode: "open_meteo", cloudTotal: 10 }), {
          providerId: "open_meteo:model_a",
          modelName: "model_a",
        }),
        bundle("open_meteo", "Open-Meteo", hour({ providerCode: "open_meteo", cloudTotal: 90 }), {
          providerId: "open_meteo:model_b",
          modelName: "model_b",
        }),
      ],
      target: "general",
      location: { coordinates },
      forecastStart: "2026-05-22T00:00:00+08:00",
      forecastEnd: "2026-05-23T00:00:00+08:00",
    });

    const cloudFlags = result.conflictFlags.filter((flag) => flag.field.includes("cloud"));
    expect(cloudFlags.map((flag) => flag.field)).toContain("multi_model_cloud_total_spread");
    expect(cloudFlags.map((flag) => flag.field)).not.toContain("cloudTotal");
    expect(result.confidenceByField.cloudTotal).toBeGreaterThanOrEqual(0.8);
    expect(
      result.summary.multiModelConsensusDiagnostics?.multiModelConfidencePenaltyByTarget.general,
    ).toBeGreaterThan(0);
  });
});

function bundle(
  providerCode: "qweather" | "open_meteo" | "meteoblue",
  providerLabelZh: string,
  hourly: NormalizedHourlyWeather,
  sourceSummaryOverrides: Partial<WeatherSourceSummary> = {},
): WeatherDataBundle {
  return {
    hourly: [hourly],
    daily: [],
    alerts: [],
    providerCode,
    providerLabelZh,
    dataMode: "fixture",
    generatedAt: "2026-05-22T00:00:00+08:00",
    noticeZh: `澶╂皵鏁版嵁锛?{providerLabelZh}`,
    missingFields: hourly.missingFields ?? [],
    estimatedFields: hourly.estimatedFields ?? [],
    sourceSummaries: [
      {
        providerCode,
        providerLabelZh,
        dataMode: "fixture",
        enabled: true,
        realCallEnabled: false,
        attempted: true,
        success: true,
        status: "available",
        availableFields: [],
        missingFields: hourly.missingFields ?? [],
        cacheHit: false,
        generatedAt: "2026-05-22T00:00:00+08:00",
        messageZh: `${providerLabelZh} available`,
        ...sourceSummaryOverrides,
      },
    ],
  };
}

function hour(overrides: Partial<NormalizedHourlyWeather> = {}): NormalizedHourlyWeather {
  return {
    time: "2026-05-22T06:00:00+08:00",
    temperature: 15,
    feelsLike: 14,
    humidity: 82,
    dewPointSpread: 2.8,
    pressure: 1006,
    windSpeed: 2.6,
    windGust: 4.2,
    windDirection: 135,
    precipitationProbability: 12,
    precipitation: 0,
    visibility: 22,
    dewPoint: 12.2,
    cloudTotal: 48,
    cloudLow: 20,
    cloudMid: 35,
    cloudHigh: 42,
    weatherCode: "3",
    providerCode: "open_meteo",
    providerLabelZh: "Open-Meteo",
    dataMode: "fixture",
    sourceConfidence: 0.82,
    missingFields: [],
    ...overrides,
  };
}
