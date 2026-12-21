import { MockTerrainProvider, resolveMilkyWayTerrainHorizonAssessment } from "@photo-weather/terrain";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type {
  ForecastCalculationResult,
  NormalizedDailyWeather,
  NormalizedHourlyWeather,
} from "@photo-weather/shared";
import type {
  AirQuality,
  CurrentWeather,
  WeatherAlert,
  WeatherDataBundle,
  WeatherProvider,
  WeatherRequestInput,
} from "@photo-weather/weather";
import { buildApiServer } from "../server.js";
import { createFakeDatabaseClient, testAuthConfig } from "./fake-db.js";
import {
  AstroServiceClientError,
  astroServiceInvalidResponseMessage,
  astroServiceTimeoutMessage,
  astroServiceUrlMissingMessage,
  astroServiceUnavailableMessage,
  type AstroServiceCalculationResponse,
  type AstroServiceClientLike,
  type AstroServiceCalculateInput,
  type AstroServiceTerrainDemProfileQueryInput,
  type AstroServiceTerrainDemProfileQueryResponse,
} from "../astro-service-client.js";

const forecastTestAuthConfig = { ...testAuthConfig, adminAuthBypass: true };

const validPayload = {
  name: "黄山光明顶",
  source: "local_photo_spot",
  latitudeGcj02: 30.13254,
  longitudeGcj02: 118.16876,
  latitudeWgs84: 30.13012,
  longitudeWgs84: 118.16389,
  horizon: "48h",
  target: "cloud_sea",
  locationId: "location-huangshan",
  photoSpotId: "spot-guangmingding",
} as const;

function addOneDay(date: string): string {
  const [year, month, day] = date.split("-").map(Number);
  const next = new Date(Date.UTC(year ?? 0, (month ?? 1) - 1, (day ?? 1) + 1));
  return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, "0")}-${String(
    next.getUTCDate(),
  ).padStart(2, "0")}`;
}

function addDays(date: string, days: number): string {
  const [year, month, day] = date.split("-").map(Number);
  const next = new Date(Date.UTC(year ?? 0, (month ?? 1) - 1, (day ?? 1) + days));
  return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, "0")}-${String(
    next.getUTCDate(),
  ).padStart(2, "0")}`;
}

function isoHourFrom(start: string, index: number): string {
  const offset = start.slice(-6);
  const offsetMinutes = offsetToMinutes(offset);
  const date = new Date(Date.parse(start) + index * 60 * 60 * 1000);
  const local = new Date(date.getTime() + offsetMinutes * 60 * 1000);
  return `${local.getUTCFullYear()}-${pad2(local.getUTCMonth() + 1)}-${pad2(
    local.getUTCDate(),
  )}T${pad2(local.getUTCHours())}:00:00${offset}`;
}

function offsetToMinutes(offset: string): number {
  const sign = offset.startsWith("-") ? -1 : 1;
  const [hours, minutes] = offset.slice(1).split(":").map(Number);
  return sign * ((hours ?? 0) * 60 + (minutes ?? 0));
}

function pad2(value: number): string {
  return value.toString().padStart(2, "0");
}

function dateForIndex(index: number, start = "2026-05-20T00:00:00+08:00"): string {
  return isoHourFrom(start, index * 24).slice(0, 10);
}

function buildQWeatherHourlyPayload(
  options: { readonly start?: string; readonly hours?: number } = {},
) {
  const start = options.start ?? "2026-05-20T00:00:00+08:00";
  const hours = options.hours ?? 48;
  return {
    code: "200",
    hourly: Array.from({ length: hours }, (_, index) => ({
      fxTime: isoHourFrom(start, index),
      temp: String(12 + (index % 6)),
      feelsLike: String(10 + (index % 5)),
      humidity: "82",
      dew: "10",
      pressure: "1008",
      windSpeed: "9",
      windGust: "16",
      wind360: "120",
      pop: "12",
      precip: "0",
      vis: "22",
      cloud: "52",
      icon: "101",
      text: "多云",
    })),
  };
}

function buildQWeatherDailyPayload(
  options: { readonly start?: string; readonly days?: number } = {},
) {
  const start = options.start ?? "2026-05-20T00:00:00+08:00";
  const days = options.days ?? 3;
  return {
    code: "200",
    daily: Array.from({ length: days }, (_, index) => ({
      fxDate: dateForIndex(index, start),
      tempMin: "8",
      tempMax: "18",
      pop: "20",
      textDay: "多云",
      textNight: "晴",
      sunrise: "05:10",
      sunset: "18:55",
    })),
  };
}

function buildOpenMeteoPayload(
  options: { readonly start?: string; readonly hours?: number; readonly days?: number } = {},
) {
  const start = options.start ?? "2026-05-20T00:00:00+08:00";
  const hours = options.hours ?? 48;
  const days = options.days ?? 3;
  const times = Array.from({ length: hours }, (_, index) => isoHourFrom(start, index).slice(0, 16));
  const dates = Array.from({ length: days }, (_, index) => dateForIndex(index, start));

  return {
    utc_offset_seconds: 28800,
    current: {
      temperature_2m: 13,
      relative_humidity_2m: 84,
      wind_speed_10m: 11,
      wind_direction_10m: 125,
      weather_code: 2,
    },
    hourly: {
      time: times,
      temperature_2m: times.map((_, index) => 12 + (index % 6)),
      relative_humidity_2m: times.map(() => 84),
      dew_point_2m: times.map(() => 10),
      cloud_cover: times.map(() => 55),
      cloud_cover_low: times.map(() => 24),
      cloud_cover_mid: times.map(() => 38),
      cloud_cover_high: times.map(() => 48),
      visibility: times.map(() => 22000),
      wind_speed_10m: times.map(() => 2.8),
      wind_gusts_10m: times.map(() => 5),
      wind_direction_10m: times.map(() => 125),
      pressure_msl: times.map(() => 1008),
      precipitation_probability: times.map(() => 12),
      precipitation: times.map(() => 0),
      weather_code: times.map(() => 2),
    },
    daily: {
      time: dates,
      weather_code: dates.map(() => 2),
      temperature_2m_min: dates.map(() => 8),
      temperature_2m_max: dates.map(() => 18),
      precipitation_probability_max: dates.map(() => 20),
      sunrise: dates.map((date) => `${date}T05:10`),
      sunset: dates.map((date) => `${date}T18:55`),
    },
  };
}

function buildOpenMeteoAirQualityPayload(
  options: { readonly start?: string; readonly hours?: number } = {},
) {
  const start = options.start ?? "2026-05-20T00:00:00+08:00";
  const hours = options.hours ?? 48;
  const times = Array.from({ length: hours }, (_, index) => isoHourFrom(start, index).slice(0, 16));

  return {
    utc_offset_seconds: 28800,
    hourly: {
      time: times,
      pm10: times.map((_, index) => (index >= 16 && index <= 20 ? 118 : 30)),
      pm2_5: times.map((_, index) => (index >= 16 && index <= 20 ? 52 : 16)),
      aerosol_optical_depth: times.map((_, index) => (index >= 16 && index <= 20 ? 0.46 : 0.12)),
      dust: times.map((_, index) => (index >= 16 && index <= 20 ? 105 : 8)),
    },
  };
}

function buildMeteobluePayload(
  options: { readonly start?: string; readonly hours?: number; readonly days?: number } = {},
) {
  const start = options.start ?? "2026-05-20T00:00:00+08:00";
  const hours = options.hours ?? 48;
  const days = options.days ?? 3;
  const times = Array.from({ length: hours }, (_, index) => isoHourFrom(start, index));
  const dates = Array.from({ length: days }, (_, index) => dateForIndex(index, start));

  return {
    metadata: { name: "basic-1h_clouds-1h" },
    units: {
      temperature: "C",
      windspeed: "m/s",
      windgust: "m/s",
      sealevelpressure: "hPa",
      precipitation: "mm",
      visibility: "km",
    },
    data_1h: {
      time: times,
      temperature: times.map((_, index) => 11 + (index % 6)),
      felttemperature: times.map((_, index) => 9 + (index % 5)),
      relativehumidity: times.map(() => 86),
      dewpointtemperature: times.map(() => 10),
      sealevelpressure: times.map(() => 1007),
      windspeed: times.map(() => 3.2),
      windgust: times.map(() => 5.1),
      winddirection: times.map(() => 130),
      precipitation_probability: times.map(() => 15),
      precipitation: times.map(() => 0),
      visibility: times.map(() => 24),
      cloudcover: times.map(() => 58),
      lowclouds: times.map(() => 26),
      midclouds: times.map(() => 40),
      highclouds: times.map(() => 52),
      pictocode: times.map(() => 2),
    },
    data_day: {
      time: dates,
      temperature_min: dates.map(() => 8),
      temperature_max: dates.map(() => 18),
      precipitation_probability: dates.map(() => 20),
    },
  };
}

function configureRealWeatherProviders(
  state: Awaited<ReturnType<typeof createFakeDatabaseClient>>["state"],
) {
  const qweather = state.providers.get("weather:qweather");
  state.providers.set("weather:qweather", {
    ...qweather,
    enabled: true,
    configJson: {
      ...(qweather.configJson ?? {}),
      realCallEnabled: true,
      apiHost: "qweather.example",
    },
    secretJson: { apiKey: "qweather-secret" },
  });

  const openMeteo = state.providers.get("weather:open_meteo");
  state.providers.set("weather:open_meteo", {
    ...openMeteo,
    enabled: true,
    configJson: {
      ...(openMeteo.configJson ?? {}),
      realCallEnabled: true,
      mode: "free",
    },
    secretJson: {},
  });

  const meteoblue = state.providers.get("weather:meteoblue");
  state.providers.set("weather:meteoblue", {
    ...meteoblue,
    enabled: true,
    configJson: {
      ...(meteoblue.configJson ?? {}),
      realCallEnabled: true,
      baseUrl: "https://my.meteoblue.com",
      packages: "basic-1h,clouds-1h",
    },
    secretJson: { apiKey: "meteoblue-secret" },
  });
}

function buildAstroServiceResponse(
  input: AstroServiceCalculateInput,
): AstroServiceCalculationResponse {
  const date = input.startDateTime.slice(0, 10);
  const nextDate = addOneDay(date);

  return {
    forecastStart: input.startDateTime,
    forecastEnd: `${nextDate}T00:00:00+08:00`,
    targetDates: [date],
    sun: {
      daily: [
        {
          date,
          sunrise: `${date}T05:08:00+08:00`,
          sunset: `${date}T18:58:00+08:00`,
          solarNoon: `${date}T12:03:00+08:00`,
          civilDawn: `${date}T04:42:00+08:00`,
          civilDusk: `${date}T19:24:00+08:00`,
          nauticalDawn: `${date}T04:10:00+08:00`,
          nauticalDusk: `${date}T19:57:00+08:00`,
          astronomicalDawn: `${date}T03:36:00+08:00`,
          astronomicalDusk: `${date}T20:31:00+08:00`,
          sunriseAzimuth: 67.2,
          sunsetAzimuth: 292.8,
        },
      ],
    },
    moon: {
      daily: [
        {
          date,
          moonPhaseValue: 0.26,
          moonPhaseNameZh: "盈凸月",
          moonIllumination: 0.36,
          waxingOrWaning: "waxing",
          moonrise: `${date}T10:42:00+08:00`,
          moonset: `${nextDate}T00:28:00+08:00`,
          moonAltitudeByHour: [
            { time: `${date}T20:00:00+08:00`, altitude: 32, azimuth: 250 },
            { time: `${nextDate}T01:00:00+08:00`, altitude: -7, azimuth: 296 },
          ],
          moonImpactLevel: "medium",
          moonImpactScore: 44,
          moonImpactReasonsZh: ["月亮照明处于 20%-50% 区间，月亮高度会决定干扰强度。"],
        },
      ],
      altitudeByHour: [
        { time: `${date}T20:00:00+08:00`, altitude: 32, azimuth: 250 },
        { time: `${nextDate}T01:00:00+08:00`, altitude: -7, azimuth: 296 },
      ],
    },
    night: {
      astronomicalNightWindows: [
        {
          date,
          start: `${date}T20:31:00+08:00`,
          end: `${nextDate}T03:35:00+08:00`,
          durationMinutes: 424,
          noteZh: "太阳高度低于 -18°。",
        },
      ],
      moonlessNightWindows: [
        {
          date,
          start: `${nextDate}T00:28:00+08:00`,
          end: `${nextDate}T03:35:00+08:00`,
          durationMinutes: 187,
          reasonZh: "月落后进入低月光影响窗口。",
        },
      ],
    },
    milkyWay: {
      candidateWindows: [
        {
          date,
          start: `${date}T22:20:00+08:00`,
          end: `${nextDate}T03:35:00+08:00`,
          bestTime: `${nextDate}T02:10:00+08:00`,
          minAltitude: 8,
          maxAltitude: 31,
          directionZh: "东南方",
          confidenceLevel: "high",
          noteZh: "银心高度超过 5° 的可见候选窗口。",
        },
      ],
      recommendedWindows: [
        {
          date,
          start: `${nextDate}T00:28:00+08:00`,
          end: `${nextDate}T03:35:00+08:00`,
          bestTime: `${nextDate}T02:10:00+08:00`,
          durationMinutes: 187,
          directionZh: "东南方",
          moonImpactLevel: "low",
          galacticCenterMaxAltitude: 31,
          reasonZh: "该窗口同时位于天文黑夜、低月光影响窗口和银心有效高度候选窗口内。",
          limitationsZh: ["天气数据仍为演示数据。"],
        },
      ],
      directionSummaryZh: "优先面向东南方观察银心位置。",
      calculationNoteZh: "银心位置由本地天文服务计算。",
    },
    calculationBasis: {
      ephemerisFileName: "de421.bsp",
      coordinateSystem: "WGS84",
      timezone: input.timezone,
      elevationMeters: input.elevationMeters,
      generatedAt: `${date}T00:00:01+08:00`,
      computeElapsedMs: 1200,
      samplingResolutionMinutes: {
        sunCrossing: 10,
        solarNoon: 10,
        moonAltitude: 60,
        moonlessWindow: 5,
        moonImpact: 15,
        galacticCenter: 10,
      },
    },
  };
}

function buildMultiDayAstroServiceResponse(
  input: AstroServiceCalculateInput,
  days: number,
): AstroServiceCalculationResponse {
  const base = buildAstroServiceResponse(input);
  const startDate = input.startDateTime.slice(0, 10);
  const targetDates = Array.from({ length: days }, (_, index) => addDays(startDate, index));
  const lastDate = targetDates[targetDates.length - 1] ?? startDate;
  const baseSun = base.sun.daily[0]!;
  const baseMoon = base.moon.daily[0]!;

  return {
    ...base,
    forecastEnd: `${addOneDay(lastDate)}T00:00:00+08:00`,
    targetDates,
    sun: {
      daily: targetDates.map((date, index) => ({
        ...baseSun,
        date,
        sunrise: `${date}T05:${String(8 + (index % 4)).padStart(2, "0")}:00+08:00`,
        sunset: `${date}T18:${String(50 + (index % 6)).padStart(2, "0")}:00+08:00`,
        solarNoon: `${date}T12:03:00+08:00`,
        civilDawn: `${date}T04:42:00+08:00`,
        civilDusk: `${date}T19:24:00+08:00`,
        nauticalDawn: `${date}T04:10:00+08:00`,
        nauticalDusk: `${date}T19:57:00+08:00`,
        astronomicalDawn: `${date}T03:36:00+08:00`,
        astronomicalDusk: `${date}T20:31:00+08:00`,
        sunriseAzimuth: 67.2 + index,
        sunsetAzimuth: 292.8 - index,
        sunriseGlowBestStart: `${date}T05:02:00+08:00`,
        sunriseGlowBestEnd: `${date}T05:18:00+08:00`,
        sunsetGlowBestStart: `${date}T18:44:00+08:00`,
        sunsetGlowBestEnd: `${date}T19:02:00+08:00`,
      })),
    },
    moon: {
      daily: targetDates.map((date, index) => ({
        ...baseMoon,
        date,
        moonrise: `${date}T10:42:00+08:00`,
        moonset: `${addOneDay(date)}T00:28:00+08:00`,
        moonAltitudeByHour: [
          { time: `${date}T20:00:00+08:00`, altitude: 32, azimuth: 250 },
          { time: `${addOneDay(date)}T01:00:00+08:00`, altitude: -7, azimuth: 296 },
        ],
        moonImpactLevel: index % 2 === 0 ? "low" : "medium",
      })),
      altitudeByHour: targetDates.flatMap((date) => [
        { time: `${date}T20:00:00+08:00`, altitude: 32, azimuth: 250 },
        { time: `${addOneDay(date)}T01:00:00+08:00`, altitude: -7, azimuth: 296 },
      ]),
    },
    night: {
      astronomicalNightWindows: targetDates.map((date) => ({
        date,
        start: `${date}T20:31:00+08:00`,
        end: `${addOneDay(date)}T03:35:00+08:00`,
        durationMinutes: 424,
        noteZh: "太阳高度低于 -18 度。",
      })),
      moonlessNightWindows: targetDates.map((date) => ({
        date,
        start: `${addOneDay(date)}T00:28:00+08:00`,
        end: `${addOneDay(date)}T03:35:00+08:00`,
        durationMinutes: 187,
        reasonZh: "月落后进入低月光影响窗口。",
      })),
    },
    milkyWay: {
      ...base.milkyWay,
      candidateWindows: targetDates.map((date, index) => ({
        ...base.milkyWay.candidateWindows[0]!,
        date,
        start: `${date}T22:20:00+08:00`,
        end: `${addOneDay(date)}T03:35:00+08:00`,
        bestTime: `${addOneDay(date)}T02:10:00+08:00`,
        bestAzimuth: 146 + index,
        maxAltitude: 31 + (index % 3),
      })),
      recommendedWindows: targetDates.map((date, index) => ({
        ...base.milkyWay.recommendedWindows[0]!,
        date,
        start: `${addOneDay(date)}T00:28:00+08:00`,
        end: `${addOneDay(date)}T03:35:00+08:00`,
        bestTime: `${addOneDay(date)}T02:10:00+08:00`,
        bestAzimuth: 146 + index,
        galacticCenterMaxAltitude: 31 + (index % 3),
      })),
    },
  };
}

function buildTerrainDemProfileResponse(
  overrides: Partial<AstroServiceTerrainDemProfileQueryResponse> = {},
): AstroServiceTerrainDemProfileQueryResponse {
  return {
    available: true,
    dataAvailable: true,
    sourceName: "Synthetic DEM",
    datasetName: "Synthetic terrain DEM",
    datasetYear: 2026,
    datasetVersion: "test-dem-v1",
    checksumShort: "abc123def456",
    observerElevationMeters: 1860,
    observerElevationSource: "input",
    target: "milky_way",
    targetAzimuthDegrees: 146,
    targetAltitudeDegrees: 31,
    horizonAltitudeDegrees: 34,
    obstructionClearanceDegrees: -3,
    obstructionLevel: "obstructed",
    confidence: "high",
    sampleCount: 120,
    validSampleCount: 118,
    maxSampleDistanceMeters: 30000,
    maxObstructionSample: {
      distanceMeters: 4200,
      latitudeWgs84: 30.104,
      longitudeWgs84: 118.198,
      terrainElevationMeters: 2420,
      apparentTerrainAngleDegrees: 34,
    },
    profileSamples: [
      {
        distanceMeters: 4200,
        latitudeWgs84: 30.104,
        longitudeWgs84: 118.198,
        terrainElevationMeters: 2420,
        apparentTerrainAngleDegrees: 34,
      },
    ],
    calculationBasis: {
      samplingConfigVersion: "terrain-dem-profile-v1",
      coordinateSystem: "WGS84",
      verticalUnit: "meter",
      maxDistanceMeters: 30000,
      sampleIntervalMeters: 250,
      requestedSampleCount: 120,
      demResolutionMeters: 30,
      obstructionRule: "clearance = target altitude - terrain horizon altitude",
    },
    demCoverage: {
      requiredTileId: "Copernicus_DSM_COG_30_N30_00_E118_00_DEM",
      status: "available",
      coveredByActiveDataset: true,
      tileFileExists: true,
      tileMetadataExists: true,
      sourceName: "Copernicus DEM GLO-90 COG",
      datasetName: "Copernicus DEM GLO-90",
      datasetVersion: "2021",
      datasetYear: 2021,
      resolutionMeters: 90,
      localPath:
        "/app/data/terrain-dem/incoming/Copernicus_DSM_COG_30_N30_00_E118_00_DEM/Copernicus_DSM_COG_30_N30_00_E118_00_DEM.tif",
      noteZh: "当前坐标已落在激活 DEM 数据集覆盖范围内。",
    },
    terrainHorizonNoteZh: "已使用本地 DEM 沿目标方位采样地形剖面。",
    queryElapsedMs: 9.8,
    cacheHit: false,
    ...overrides,
  };
}

function buildTerrainDemProfileResponseForInput(
  input: AstroServiceTerrainDemProfileQueryInput,
  overrides: Partial<AstroServiceTerrainDemProfileQueryResponse> = {},
): AstroServiceTerrainDemProfileQueryResponse {
  const horizonAltitudeDegrees =
    input.target === "sunrise" ? 5.5 : input.target === "sunset" ? 6.5 : 34;
  const targetAltitudeDegrees =
    input.targetAltitudeDegrees ?? (input.target === "milky_way" ? 31 : 1);

  return buildTerrainDemProfileResponse({
    target: input.target,
    targetAzimuthDegrees: input.targetAzimuthDegrees,
    targetAltitudeDegrees,
    horizonAltitudeDegrees,
    obstructionClearanceDegrees: Number(
      (targetAltitudeDegrees - horizonAltitudeDegrees).toFixed(1),
    ),
    obstructionLevel: horizonAltitudeDegrees > targetAltitudeDegrees ? "obstructed" : "clear",
    ...overrides,
  });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function dedupeHour(overrides: Partial<NormalizedHourlyWeather> = {}): NormalizedHourlyWeather {
  return {
    time: "2026-05-20T00:00:00+08:00",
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
    weatherTextZh: "Partly cloudy",
    providerCode: "qweather",
    providerLabelZh: "QWeather",
    dataMode: "real",
    sourceConfidence: 0.86,
    missingFields: [],
    ...overrides,
  };
}

function buildDedupeWeatherProvider(calls: { current: number }): WeatherProvider {
  const firstHour = dedupeHour({
    time: "2026-05-20T00:00:00+08:00",
    providerCode: "qweather",
    providerLabelZh: "QWeather",
    dataMode: "real",
  });
  const hourly = Array.from({ length: 54 }, (_, index) => ({
    ...firstHour,
    time: isoHourFrom("2026-05-20T00:00:00+08:00", index),
    temperature: 12 + (index % 6),
  }));
  const daily: readonly NormalizedDailyWeather[] = [0, 1, 2].map((index) => ({
    date: dateForIndex(index),
    tempMin: 8,
    tempMax: 18,
    precipitationProbability: 20,
    precipitation: 0,
    windSpeed: 2.6,
    windGust: 4.2,
    windDirection: 135,
    humidity: 82,
    visibility: 22,
    cloudTotal: 48,
    cloudLow: 20,
    cloudMid: 35,
    cloudHigh: 42,
    weatherSummary: "Partly cloudy",
    sunrise: `${dateForIndex(index)}T05:10:00+08:00`,
    sunset: `${dateForIndex(index)}T18:55:00+08:00`,
    providerCode: "qweather",
    providerLabelZh: "QWeather",
    dataMode: "real",
    missingFields: [],
  }));

  return {
    source: {
      providerCode: "qweather",
      displayName: "QWeather",
      providerLabelZh: "QWeather",
      isMock: false,
      mode: "real",
    },
    async getCurrentWeather(input: WeatherRequestInput): Promise<CurrentWeather> {
      calls.current += 1;
      await delay(25);
      return {
        provider: "qweather",
        observedAt: firstHour.time,
        coordinates: input.coordinates,
        condition: "partly_cloudy",
        summary: "Partly cloudy",
        temperatureCelsius: 12,
        feelsLikeCelsius: 11,
        humidityPercent: 82,
        cloudCoverPercent: 48,
        windSpeedMetersPerSecond: 2.6,
        visibilityKilometers: 22,
      };
    },
    async getHourlyForecast(
      _input: WeatherRequestInput,
    ): Promise<readonly NormalizedHourlyWeather[]> {
      return hourly;
    },
    async getDailyForecast(
      _input: WeatherRequestInput,
    ): Promise<readonly NormalizedDailyWeather[]> {
      return daily;
    },
    async getWeatherAlerts(_input: WeatherRequestInput): Promise<readonly WeatherAlert[]> {
      return [];
    },
    async getAirQuality(_input: WeatherRequestInput): Promise<AirQuality> {
      return {
        provider: "qweather",
        observedAt: firstHour.time,
        aqi: 35,
        category: "good",
        pm25: 14,
        pm10: 22,
      };
    },
    normalizeHourlyWeather(_input: unknown): readonly NormalizedHourlyWeather[] {
      return hourly;
    },
    normalizeDailyWeather(_input: unknown): readonly NormalizedDailyWeather[] {
      return daily;
    },
    normalizeWeatherData(_input: unknown): WeatherDataBundle {
      return {
        hourly,
        daily,
        alerts: [],
        providerCode: "qweather",
        providerLabelZh: "QWeather",
        dataMode: "real",
        generatedAt: firstHour.time,
        noticeZh: "Weather data: QWeather",
      };
    },
  };
}

describe("forecast query validation route", () => {
  let app: FastifyInstance | undefined;

  it("returns 202 for slow calculations and polling joins the same in-flight work", async () => {
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const calculate = vi.fn(async (input: AstroServiceCalculateInput) => {
      await gate;
      return buildAstroServiceResponse(input);
    });
    app = buildApiServer({
      authConfig: forecastTestAuthConfig,
      astroServiceClient: { calculate },
      logger: false,
      env: {
        ...process.env,
        ENABLE_ASTRO_SERVICE: "1",
        ASTRO_SERVICE_URL: "http://127.0.0.1:4100",
        FORECAST_CALCULATE_RESPONSE_WAIT_MS: "10",
      },
    });
    const request = {
      method: "POST" as const,
      url: "/forecast/calculate",
      headers: { prefer: "respond-async" },
      payload: { ...validPayload, target: "astro" },
    };
    const first = await app.inject(request);
    expect(first.statusCode).toBe(202);
    expect(first.json()).toEqual({
      status: "processing",
      retryAfterMs: 1000,
      requestId: expect.any(String),
    });
    expect(first.headers["cache-control"]).toBe("no-store");
    const second = await app.inject(request);
    expect(second.statusCode).toBe(202);
    expect(calculate).toHaveBeenCalledTimes(1);
    finish();
    // Let the scoring tail finish even on a busy CI host, then verify the
    // polling caller receives the cached result without another calculation.
    const completed = await app.inject({ ...request, headers: {} });
    expect(completed.statusCode).toBe(200);
    expect(completed.json()).toMatchObject({ target: "astro" });
    const cached = await app.inject(request);
    expect(cached.statusCode).toBe(200);
    expect(cached.headers["x-forecast-cache"]).toBe("hit");
    expect(calculate).toHaveBeenCalledTimes(1);
  });

  afterEach(async () => {
    if (app) {
      await app.close();
      app = undefined;
    }
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("normalizes a public forecast query without calling providers", async () => {
    app = buildApiServer({ authConfig: forecastTestAuthConfig, logger: false });

    const response = await app.inject({
      method: "POST",
      url: "/forecast/validate-query",
      payload: validPayload,
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      query: validPayload,
      labels: {
        horizon: "未来48小时",
        target: "云海",
      },
    });
  });

  it("rejects invalid coordinate ranges", async () => {
    app = buildApiServer({ authConfig: forecastTestAuthConfig, logger: false });

    const response = await app.inject({
      method: "POST",
      url: "/forecast/validate-query",
      payload: {
        ...validPayload,
        longitudeWgs84: 181,
      },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({
      error: "invalid_wgs84_coordinates",
      message: "当前地点缺少有效 WGS84 坐标，无法计算星空银河窗口。",
    });
  });

  it.each(["general", "cloud_sea", "glow", "astro"] as const)(
    "opens 7-day %s forecasts without authentication",
    async (target) => {
      app = buildApiServer({
        authConfig: testAuthConfig,
        logger: false,
        env: { ...process.env, ENABLE_ASTRO_SERVICE: "false" },
      });
      const response = await app.inject({
        method: "POST",
        url: "/forecast/calculate",
        payload: { ...validPayload, target, horizon: "7d" },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ target, calendarBasis: { horizonHours: 168 } });
      expect(response.json().professionalHourlyData).toHaveLength(168);
    },
  );

  it("returns 404 for the retired AI explanation endpoint before provider work", async () => {
    const getCurrentWeather = vi.fn();
    const getForecast = vi.fn();
    const weatherProvider = {
      getCurrentWeather,
      getForecast,
    } as unknown as WeatherProvider;
    app = buildApiServer({ authConfig: testAuthConfig, weatherProvider, logger: false });

    const response = await app.inject({
      method: "POST",
      url: "/forecast/ai-explain",
      payload: validPayload,
    });

    expect(response.statusCode).toBe(404);
    expect(getCurrentWeather).not.toHaveBeenCalled();
    expect(getForecast).not.toHaveBeenCalled();
  });

  it("calculates a deterministic mock forecast result without real network calls", async () => {
    const fetchMock = vi.fn(() => {
      throw new Error("real network calls are disabled in forecast tests");
    });
    vi.stubGlobal("fetch", fetchMock);
    app = buildApiServer({ authConfig: forecastTestAuthConfig, logger: false });

    const response = await app.inject({
      method: "POST",
      url: "/forecast/calculate",
      payload: validPayload,
    });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(body).toMatchObject({
      place: {
        name: "黄山光明顶",
        countryCode: "CN",
      },
      horizon: "48h",
      target: "cloud_sea",
      recommendationLabel: expect.stringMatching(
        /不建议前往|推荐重点关注|不建议专程|谨慎参考|值得等待|推荐前往/,
      ),
      isMock: true,
      dataNotice:
        "天气数据：演示数据；地形数据：演示数据；天文数据：本地算法计算。当前结果基于演示天气数据生成，仅用于体验分析流程。正式天气数据源启用后，将显示对应的数据来源与预报时间。天文时间基于地点经纬度本地计算，实际拍摄仍需结合云量、光污染和地形遮挡。",
      dataSourceLabel: "演示数据",
      weatherDataMode: "mock",
      weatherNoticeZh: "天气数据：演示数据",
    });
    expect(body.terrainAnalysis).toMatchObject({
      dataSource: "unknown",
      dataSourceLabelZh: "海拔暂未确认",
      terrainProfile: {
        locationElevation: null,
        localReliefMeters:null,
        terrainCloudSeaPotential: "low",
      },
      horizonProfile: {
        blockedDirectionsZh: expect.any(Array),
      },
    });
    expect(body.overallScore).toEqual(expect.any(Number));
    expect(body).not.toHaveProperty("aiExplanation");
    expect(body.cloudSeaAnalysis).toMatchObject({
      cloudSeaOpportunityScore: expect.any(Number),
      whiteoutRiskScore: expect.any(Number),
      travelScore: expect.any(Number),
      recommendationLabel: expect.stringMatching(/推荐重点关注|不建议专程|谨慎参考|值得等待/),
    });
    expect(body.forecastStart).toBe(body.calendarBasis.forecastStart);
    expect(body.forecastEnd).toBe(body.calendarBasis.forecastEnd);
    expect(body.targetDates).toEqual(body.calendarBasis.targetDates);
    expect(body.professionalHourlyDataTimeBasis).toMatchObject({
      timezone: "Asia/Shanghai",
      stepMinutes: 60,
      temperatureBasis: expect.stringMatching(
        /terrain_adjusted|terrain_adjusted_lapse_estimate|raw_grid|provider_point|mixed|unknown/,
      ),
      cloudLayerBasis: expect.stringMatching(/explicit_layers|partial_layers|total_only|unknown/),
      partialData: false,
    });
    expect(body.professionalHourlyData).toHaveLength(48);
    expect(body.professionalHourlyData[0]).toMatchObject({
      time: expect.any(String),
      dateLabel: expect.any(String),
      timeLabel: expect.any(String),
      weatherText: expect.any(String),
      cloudSeaSignal: expect.stringMatching(
        /可拍窗口|白墙风险|形成信号|雨后开口|霞光参考|云层纹理|普通|需复核/,
      ),
      cloudTotalPercent: expect.any(Number),
      cloudHighPercent: expect.any(Number),
      cloudMidPercent: expect.any(Number),
      cloudLowPercent: expect.any(Number),
      rawTemperatureC: expect.any(Number),
      displayedTemperatureC: expect.any(Number),
      temperatureBasis: expect.stringMatching(
        /terrain_adjusted|terrain_adjusted_lapse_estimate|raw_grid|provider_point|mixed|unknown/,
      ),
      temperatureBasisNoteZh: expect.any(String),
      cloudLayerBasis: expect.stringMatching(/explicit_layers|partial_layers|total_only|unknown/),
      dewPointC: expect.any(Number),
      dewPointSpreadC: expect.any(Number),
      relativeHumidityPercent: expect.any(Number),
      precipitationAmountMm: expect.any(Number),
      precipitationProbabilityPercent: expect.any(Number),
      visibilityMeters: expect.any(Number),
      windSpeedMs: expect.any(Number),
      windDirectionDeg: expect.any(Number),
    });
    expect(Object.keys(body.professionalHourlyData[0])).not.toEqual(
      expect.arrayContaining([
        "providerCode",
        "providerLabelZh",
        "fieldMetadata",
        "sourceNotes",
        "estimatedFields",
        "temperatureC",
      ]),
    );
    expect(JSON.stringify(body.professionalHourlyData)).not.toMatch(
      /qweather|open[-_ ]?meteo|meteoblue|api[_-]?key|secret|token/i,
    );
    expect(body.scores).toMatchObject({
      sunriseGlow: {
        label: "朝霞",
        score: expect.any(Number),
      },
      sunsetGlow: {
        label: "晚霞",
        score: expect.any(Number),
      },
      cloudSea: {
        label: "云雾",
        score: expect.any(Number),
      },
      whiteoutRisk: {
        label: "低云遮挡",
        score: expect.any(Number),
      },
      stars: {
        label: "星空",
        score: expect.any(Number),
      },
      milkyWay: {
        label: "银河",
        score: expect.any(Number),
      },
      transparency: {
        label: "通透度",
        score: expect.any(Number),
      },
    });
    expect(body.astroSummaries[0]).toMatchObject({
      timezone: "Asia/Shanghai",
      sunrise: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+08:00$/),
      sunset: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+08:00$/),
      moonPhaseNameZh: expect.stringMatching(/新月|娥眉月|上弦月|盈凸月|满月|亏凸月|下弦月|残月/),
      waxingOrWaning: expect.stringMatching(/waxing|waning|unknown/),
      lunarDateText: expect.any(String),
      calculationNoteZh:
        "月相基于本地天文算法计算；农历日期基于本地历法库生成。天文时间基于地点经纬度本地计算，实际拍摄仍需结合云量、光污染和地形遮挡。",
      moonInfo: {
        lunarDateText: expect.any(String),
      },
      milkyWayNoteZh: "银河窗口为简化本地估算，实际拍摄仍需结合云量、月光、光污染和地形遮挡。",
    });
    expect(Date.parse(body.astroSummaries[0].sunrise)).toBeLessThan(
      Date.parse(body.astroSummaries[0].sunset),
    );
    expect(body.astroSummaries[0].moonIllumination).toBeGreaterThanOrEqual(0);
    expect(body.astroSummaries[0].moonIllumination).toBeLessThanOrEqual(1);
    expect(Object.keys(body.astroSummaries[0].moonAltitudeByHour)).toHaveLength(24);
    expect(body.bestWindows.length).toBeGreaterThan(0);
    expect(body.dailySummaries.length).toBeGreaterThanOrEqual(2);
    expect(body.targetDailyBreakdown.length).toBeGreaterThanOrEqual(2);
    expect(body.calendarBasis).toMatchObject({
      timezone: "Asia/Shanghai",
      timezoneLabel: "Asia/Shanghai（中国标准时间）",
      horizonHours: 48,
      coordinateSource: "本地机位 WGS84 坐标",
      wgs84Coordinates: {
        latitude: 30.13012,
        longitude: 118.16389,
      },
    });
    expect(body.calendarBasis.targetDates.length).toBeGreaterThanOrEqual(2);
    expect(body.calendarBasis.calendarDays[0]).toMatchObject({
      lunarDateText: expect.any(String),
    });
    expect(body.keyReasons.length).toBeGreaterThan(0);
    expect(body.photographyAdvice.length).toBeGreaterThan(0);
  });

  it("returns evidence-insufficient instead of generating a forecast without real weather", async () => {
    const provider = buildDedupeWeatherProvider({ current: 0 });
    app = buildApiServer({
      authConfig: forecastTestAuthConfig,
      weatherProvider: {
        ...provider,
        async getHourlyForecast(): Promise<readonly NormalizedHourlyWeather[]> {
          return [];
        },
      },
      logger: false,
    });

    const response = await app.inject({
      method: "POST",
      url: "/forecast/calculate",
      payload: validPayload,
    });

    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({
      error: "weather_evidence_insufficient",
      message: "真实天气数据证据不足，无法生成拍摄结论；请稍后重试。",
    });
  });

  it("keeps all forecast targets usable when optional real-weather fields are missing", async () => {
    const provider = buildDedupeWeatherProvider({ current: 0 });
    app = buildApiServer({
      authConfig: forecastTestAuthConfig,
      weatherProvider: {
        ...provider,
        async getHourlyForecast(
          input: WeatherRequestInput,
        ): Promise<readonly NormalizedHourlyWeather[]> {
          const hourly = await provider.getHourlyForecast(input);
          return hourly.map((hour) => ({
            ...hour,
            pressure: null,
            windDirection: null,
            precipitationProbability: null,
            precipitation: null,
            visibility: null,
            dewPoint: null,
            dewPointSpread: null,
            cloudLow: null,
            cloudMid: null,
            cloudHigh: null,
            missingFields: [
              "pressure",
              "windDirection",
              "precipitationProbability",
              "precipitation",
              "visibility",
              "dewPoint",
              "dewPointSpread",
              "cloudLow",
              "cloudMid",
              "cloudHigh",
            ],
          }));
        },
      },
      logger: false,
    });

    const bodies = new Map<string, ForecastCalculationResult>();
    for (const target of ["general", "cloud_sea", "glow", "astro"] as const) {
      const response = await app.inject({
        method: "POST",
        url: "/forecast/calculate",
        payload: {
          ...validPayload,
          target,
          timezone: "Asia/Shanghai",
          startDateTime: "2026-05-20T00:00:00+08:00",
        },
      });
      const responseBody = response.json<ForecastCalculationResult>();
      expect(response.statusCode, `${target}: ${JSON.stringify(responseBody)}`).toBe(200);
      expect(responseBody).toMatchObject({
        target,
        weatherDataMode: "real",
        weatherEvidenceStatus: "sufficient",
      });
      bodies.set(target, responseBody);
    }

    const body = bodies.get("cloud_sea")!;
    expect(body.professionalHourlyData?.[0]).toMatchObject({
      cloudTotalPercent: expect.any(Number),
      displayedTemperatureC: expect.any(Number),
      relativeHumidityPercent: expect.any(Number),
      windSpeedMs: expect.any(Number),
      cloudLowPercent: null,
      cloudMidPercent: null,
      cloudHighPercent: null,
      precipitationAmountMm: null,
      precipitationProbabilityPercent: null,
      visibilityMeters: null,
      windDirectionDeg: null,
      missingFields: expect.arrayContaining([
        "cloudLow",
        "cloudMid",
        "cloudHigh",
        "precipitation",
        "precipitationProbability",
        "visibility",
        "windDirection",
      ]),
    });
  });

  it("dedupes identical concurrent forecast calculate requests", async () => {
    const providerCalls = { current: 0 };
    app = buildApiServer({
      authConfig: forecastTestAuthConfig,
      logger: false,
      weatherProvider: buildDedupeWeatherProvider(providerCalls),
      env: {
        ...process.env,
        ENABLE_ASTRO_SERVICE: "false",
        FORECAST_CALCULATE_CACHE_TTL_MS: "300000",
      },
    });
    const payload = {
      ...validPayload,
      timezone: "Asia/Shanghai",
      startDateTime: "2026-05-20T00:00:00+08:00",
    };

    const [firstResponse, secondResponse] = await Promise.all([
      app.inject({
        method: "POST",
        url: "/forecast/calculate",
        payload,
      }),
      app.inject({
        method: "POST",
        url: "/forecast/calculate",
        payload,
      }),
    ]);

    expect(firstResponse.statusCode).toBe(200);
    expect(secondResponse.statusCode).toBe(200);
    expect(providerCalls.current).toBe(1);
    expect(secondResponse.json()).toEqual(firstResponse.json());
  });

  it("enriches a non-seeded selected location with mocked elevation during calculation", async () => {
    const elevationProvider = {
      getElevationForLocation: vi.fn(async () => ({
        elevationMeters: 1326,
        elevationSource: "open_meteo_elevation" as const,
        elevationConfidence: "medium" as const,
      })),
    };
    app = buildApiServer({
      authConfig: forecastTestAuthConfig,
      elevationProvider,
      logger: false,
    });

    const response = await app.inject({
      method: "POST",
      url: "/forecast/calculate",
      payload: {
        ...validPayload,
        name: "非种子坐标测试点",
        source: "amap",
        latitudeGcj02: 30.2495,
        longitudeGcj02: 120.1124,
        latitudeWgs84: 30.2528,
        longitudeWgs84: 120.1078,
        elevationMeters: undefined,
        elevationSource: undefined,
        elevationConfidence: undefined,
        locationId: undefined,
        photoSpotId: undefined,
      },
    });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(elevationProvider.getElevationForLocation).toHaveBeenCalledTimes(1);
    expect(elevationProvider.getElevationForLocation).toHaveBeenCalledWith(
      expect.objectContaining({
        locationName: "非种子坐标测试点",
        coordinate: expect.objectContaining({
          latitude: 30.2528,
          longitude: 120.1078,
          system: "wgs84",
        }),
      }),
    );
    expect(body.terrainAnalysis).toMatchObject({
      dataSource: "open_meteo_elevation",
      dataSourceLabelZh: "海拔已估算",
      isMock: false,
      terrainProfile: {
        elevationMeters: 1326,
        locationElevation: 1326,
        elevationSource: "open_meteo_elevation",
        elevationConfidence: "medium",
        elevationDiff5km: null,
      },
    });
    expect(body.keyReasons.join(" ")).toContain("机位海拔约 1326 米");
    expect(body.keyReasons.join(" ")).toContain("周边高差暂未计算");
  });

  it("calculates cloud sea from browser geolocation without requiring a spot id", async () => {
    const elevationProvider = {
      getElevationForLocation: vi.fn(async () => ({
        elevationMeters: 58,
        elevationSource: "open_meteo_elevation" as const,
        elevationConfidence: "medium" as const,
      })),
    };
    app = buildApiServer({
      authConfig: forecastTestAuthConfig,
      elevationProvider,
      logger: false,
    });

    const response = await app.inject({
      method: "POST",
      url: "/forecast/calculate",
      payload: {
        name: "当前位置",
        source: "browser_geolocation",
        coordinateSource: "browser_geolocation",
        latitudeGcj02: 31.2304,
        longitudeGcj02: 121.4737,
        latitudeWgs84: 31.2304,
        longitudeWgs84: 121.4737,
        horizon: "48h",
        target: "cloud_sea",
        timezone: "Asia/Shanghai",
      },
    });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(elevationProvider.getElevationForLocation).toHaveBeenCalledWith(
      expect.objectContaining({
        locationName: "当前位置",
        coordinate: expect.objectContaining({
          latitude: 31.2304,
          longitude: 121.4737,
          system: "wgs84",
        }),
        elevationMeters: null,
        elevationSource: undefined,
        elevationConfidence: undefined,
      }),
    );
    expect(body.target).toBe("cloud_sea");
    expect(body.calendarBasis).toMatchObject({
      timezone: "Asia/Shanghai",
      coordinateSource: "浏览器定位 WGS84 坐标",
      wgs84Coordinates: {
        latitude: 31.2304,
        longitude: 121.4737,
      },
    });
    expect(body.terrainAnalysis.terrainProfile).toMatchObject({
      elevationMeters: 58,
      elevationSource: "open_meteo_elevation",
      elevationConfidence: "medium",
    });
  });

  it("uses configured real weather providers through the server pipeline with mocked fetch", async () => {
    const { client, state } = await createFakeDatabaseClient();
    configureRealWeatherProviders(state);
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("qweather.example/weatheralert/v1/current/")) {
        return new Response(
          JSON.stringify({
            metadata: { attributions: ["测试预警来源"] },
            alerts: [
              {
                id: "api-warning",
                headline: "大风橙色预警",
                description: "山地阵风较强。",
                effectiveTime: "2026-05-20T00:00:00+08:00",
                expireTime: "2026-05-20T12:00:00+08:00",
                color: { code: "orange" },
                instruction: "暂停登山拍摄。",
              },
            ],
          }),
        );
      }
      if (url.includes("qweather.example/v7/weather/now")) {
        return new Response(
          JSON.stringify({
            code: "200",
            now: {
              obsTime: "2026-05-20T00:00:00+08:00",
              temp: "13",
              feelsLike: "11",
              icon: "101",
              text: "多云",
              wind360: "120",
              windSpeed: "9",
              humidity: "82",
              pressure: "1008",
              vis: "22",
              cloud: "52",
              dew: "10",
            },
          }),
        );
      }
      if (url.includes("qweather.example/v7/weather/")) {
        return new Response(
          JSON.stringify(
            url.includes("7d") ? buildQWeatherDailyPayload() : buildQWeatherHourlyPayload(),
          ),
        );
      }
      if (url.includes("api.open-meteo.com/v1/forecast")) {
        return new Response(JSON.stringify(buildOpenMeteoPayload()));
      }
      if (url.includes("air-quality-api.open-meteo.com/v1/air-quality")) {
        return new Response(JSON.stringify(buildOpenMeteoAirQualityPayload()));
      }
      if (url.includes("my.meteoblue.com/packages/basic-1h_clouds-1h")) {
        return new Response(JSON.stringify(buildMeteobluePayload()));
      }

      throw new Error(`unexpected test URL: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    app = buildApiServer({
      dbClient: client,
      authConfig: forecastTestAuthConfig,
      env: {
        ...process.env,
        NODE_ENV: "development",
        ENABLE_ASTRO_SERVICE: "false",
      },
      logger: false,
    });

    const response = await app.inject({
      method: "POST",
      url: "/forecast/calculate",
      payload: {
        ...validPayload,
        elevationMeters: 1860,
        elevationSource: "manual",
        startDateTime: "2026-05-20T00:00:00+08:00",
        target: "general",
        horizon: "48h",
      },
    });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(body.weatherDataMode).toBe("real");
    expect(body.weatherAlertsStatus).toBe("available");
    expect(body.weatherAlerts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "api-warning",
          level: "orange",
          instruction: "暂停登山拍摄。",
        }),
      ]),
    );
    expect(body.appliedCaps).toContain("weather_alert");
    expect(body.finalScore).toBeLessThanOrEqual(35);
    expect(body.currentWeather).toMatchObject({
      providerCode: "qweather",
      rawTemperature: 13,
      temperature: 11,
      elevationAdjustedTemperature: 11,
      feelsLike: 9,
      temperatureAdjustment: expect.objectContaining({
        correctionApplied: true,
        correctionCelsius: 2,
        providerElevationKnown: false,
        correctionReason: "unknown_provider_elevation_conservative",
      }),
    });
    expect(body.weatherSourceSummaries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          providerCode: "qweather",
          attempted: true,
          success: true,
          status: "available",
        }),
        expect.objectContaining({
          providerCode: "open_meteo",
          attempted: true,
          success: true,
          status: "available",
        }),
      ]),
    );
    for (const summary of body.weatherSourceSummaries.filter(
      (source: { providerCode: string; success: boolean }) =>
        source.success && ["qweather", "open_meteo", "meteoblue"].includes(source.providerCode),
    )) {
      expect(summary.statusCode).toBe(200);
      expect(summary.returnedHours).toBeGreaterThan(0);
      expect(summary.latencyMs).toEqual(expect.any(Number));
    }
    expect(body.weatherFusionSummary).toMatchObject({
      confidenceLevel: expect.stringMatching(/^(medium|high)$/),
      confidenceByTarget: expect.objectContaining({
        general: expect.any(Number),
        cloud_sea: expect.any(Number),
      }),
      transparencyPenaltyByTarget: expect.objectContaining({
        general: expect.any(Number),
        glow: expect.any(Number),
        astro: expect.any(Number),
        cloud_sea: expect.any(Number),
      }),
      aerosolDiagnostics: expect.objectContaining({
        aerosolHoursAvailable: expect.any(Number),
        aerosolSuppressedHours: expect.any(Number),
        aerosolPoorHours: expect.any(Number),
        maxAerosolOpticalDepth550: expect.any(Number),
        maxPm25: expect.any(Number),
        maxPm10: expect.any(Number),
        maxDust: expect.any(Number),
      }),
    });
    expect(body.weatherFusionSummary.aerosolDiagnostics.aerosolHoursAvailable).toBeGreaterThan(0);
    expect(body.weatherFusionSummary.aerosolDiagnostics.aerosolSuppressedHours).toBeGreaterThan(0);
    expect(body.weatherFusionSummary.aerosolConflictFlagsCount).toBeGreaterThan(0);
    expect(
      body.weatherProviderRuntimeSnapshot.every((source: { providerCode: string }) =>
        ["qweather", "open_meteo"].includes(source.providerCode),
      ),
    ).toBe(true);
    expect(
      body.weatherSourceSummaries.some(
        (source: { providerCode: string }) => source.providerCode === "meteoblue",
      ),
    ).toBe(false);
    expect(fetchMock.mock.calls.some((call) => String(call[0]).includes("meteoblue.com"))).toBe(
      false,
    );
    expect(body.currentWeather).toMatchObject({
      dataKind: "observation",
      observedAt: "2026-05-20T00:00:00+08:00",
      cloudLow: null,
      cloudMid: null,
      cloudHigh: null,
      windGust: null,
      precipitationProbabilityPercent: null,
      visibility: expect.any(Number),
    });
    expect(body.professionalHourlyData[0]).toMatchObject({
      cloudLowPercent: expect.any(Number),
      cloudMidPercent: expect.any(Number),
      cloudHighPercent: expect.any(Number),
    });
    expect(body.clothingGuide.titleZh).toEqual(expect.any(String));
    expect(JSON.stringify(body)).not.toContain("qweather-secret");
    expect(JSON.stringify(body)).not.toContain("meteoblue-secret");
  });

  it("keeps forecast calculation available when one Open-Meteo model fails", async () => {
    const { client, state } = await createFakeDatabaseClient();
    configureRealWeatherProviders(state);
    const openMeteoProvider = state.providers.get("weather:open_meteo");
    state.providers.set("weather:open_meteo", {
      ...openMeteoProvider,
      configJson: {
        ...(openMeteoProvider.configJson ?? {}),
        realCallEnabled: true,
        mode: "free",
        modelList: "best_match,gfs_seamless",
      },
    });
    const requestedOpenMeteoModels: string[] = [];
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("qweather.example/v7/weather/now")) {
        return new Response(
          JSON.stringify({
            code: "200",
            now: {
              obsTime: "2026-05-20T00:00:00+08:00",
              temp: "13",
              feelsLike: "11",
              icon: "101",
              text: "澶氫簯",
              wind360: "120",
              windSpeed: "9",
              humidity: "82",
              pressure: "1008",
              vis: "22",
              cloud: "52",
              dew: "10",
            },
          }),
        );
      }
      if (url.includes("qweather.example/v7/weather/")) {
        return new Response(
          JSON.stringify(
            url.includes("7d") ? buildQWeatherDailyPayload() : buildQWeatherHourlyPayload(),
          ),
        );
      }
      if (url.includes("api.open-meteo.com/v1/forecast")) {
        const model = new URL(url).searchParams.get("models") ?? "missing";
        requestedOpenMeteoModels.push(model);
        if (model === "gfs_seamless") {
          return new Response(JSON.stringify({ reason: "unsupported model variables" }), {
            status: 400,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response(JSON.stringify(buildOpenMeteoPayload()));
      }
      if (url.includes("my.meteoblue.com/packages/basic-1h_clouds-1h")) {
        return new Response(JSON.stringify(buildMeteobluePayload()));
      }

      throw new Error(`unexpected test URL: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    app = buildApiServer({
      dbClient: client,
      authConfig: forecastTestAuthConfig,
      env: {
        ...process.env,
        NODE_ENV: "development",
        ENABLE_ASTRO_SERVICE: "false",
      },
      logger: false,
    });

    const response = await app.inject({
      method: "POST",
      url: "/forecast/calculate",
      payload: {
        ...validPayload,
        startDateTime: "2026-05-20T00:00:00+08:00",
        target: "general",
        horizon: "48h",
      },
    });
    const body = response.json();
    const openMeteoSummaries = body.weatherSourceSummaries.filter(
      (summary: { providerCode: string }) => summary.providerCode === "open_meteo",
    );

    expect(response.statusCode).toBe(200);
    expect(body.weatherDataMode).toBe("real");
    expect(requestedOpenMeteoModels).toEqual(
      expect.arrayContaining(["icon_global", "best_match", "gfs_seamless"]),
    );
    expect(openMeteoSummaries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          providerId: "openMeteoForecastCloudLayerProvider:best_match",
          modelName: "best_match",
          success: true,
        }),
        expect.objectContaining({
          providerId: "openMeteoForecastCloudLayerProvider:gfs_seamless",
          modelName: "gfs_seamless",
          success: false,
          errorCategory: "provider_error",
        }),
      ]),
    );
    expect(JSON.stringify(body)).not.toContain("qweather-secret");
    expect(JSON.stringify(body)).not.toContain("meteoblue-secret");
  });

  it("requests buffered provider coverage before clipping future48 Cloud Sea display rows", async () => {
    const { client, state } = await createFakeDatabaseClient();
    configureRealWeatherProviders(state);
    const rollingStart = "2026-06-04T00:00:00+08:00";
    const requestedUrls: string[] = [];
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.includes("qweather.example/v7/weather/now")) {
        return new Response(
          JSON.stringify({
            code: "200",
            now: {
              obsTime: "2026-06-04T08:22:00+08:00",
              temp: "13",
              feelsLike: "11",
              icon: "101",
              text: "多云",
              wind360: "120",
              windSpeed: "9",
              humidity: "82",
              pressure: "1008",
              vis: "22",
              cloud: "52",
              dew: "10",
            },
          }),
        );
      }
      if (url.includes("qweather.example/v7/weather/")) {
        return new Response(
          JSON.stringify(
            url.includes("/7d") || url.includes("/15d")
              ? buildQWeatherDailyPayload({ start: rollingStart, days: 3 })
              : buildQWeatherHourlyPayload({ start: rollingStart, hours: 72 }),
          ),
        );
      }
      if (url.includes("api.open-meteo.com/v1/forecast")) {
        return new Response(
          JSON.stringify(buildOpenMeteoPayload({ start: rollingStart, hours: 72, days: 3 })),
        );
      }
      if (url.includes("my.meteoblue.com/packages/basic-1h_clouds-1h")) {
        return new Response(
          JSON.stringify(buildMeteobluePayload({ start: rollingStart, hours: 72, days: 3 })),
        );
      }

      throw new Error(`unexpected test URL: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    app = buildApiServer({
      dbClient: client,
      authConfig: forecastTestAuthConfig,
      env: {
        ...process.env,
        NODE_ENV: "development",
        ENABLE_ASTRO_SERVICE: "false",
      },
      logger: false,
    });

    const response = await app.inject({
      method: "POST",
      url: "/forecast/calculate",
      payload: {
        ...validPayload,
        target: "cloud_sea",
        horizon: "48h",
        timezone: "Asia/Shanghai",
        startDateTime: "2026-06-04T08:22:00+08:00",
      },
    });
    const body = response.json();
    const openMeteoUrl = requestedUrls.find((url) => {
      if (!url.includes("api.open-meteo.com/v1/forecast")) {
        return false;
      }
      const params = new URL(url).searchParams;
      return params.get("forecast_hours") === "55" && params.get("forecast_days") === "3";
    });

    expect(response.statusCode).toBe(200);
    expect(openMeteoUrl).toBeDefined();
    const openMeteoParams = new URL(openMeteoUrl!).searchParams;
    // One extra source hour closes the final preceding-hour rain/gust interval.
    expect(openMeteoParams.get("forecast_hours")).toBe("55");
    expect(openMeteoParams.get("forecast_days")).toBe("3");
    expect(requestedUrls).toEqual(
      expect.arrayContaining([
        expect.stringContaining("qweather.example/v7/weather/72h"),
        expect.stringContaining("qweather.example/v7/weather/7d"),
      ]),
    );
    expect(body.professionalHourlyData).toHaveLength(48);
    expect(body.professionalHourlyData[0]).toMatchObject({
      time: "2026-06-04T09:00:00+08:00",
    });
    expect(body.professionalHourlyData.at(-1)).toMatchObject({
      time: "2026-06-06T08:00:00+08:00",
    });
    expect(body.professionalHourlyDataTimeBasis).toMatchObject({
      anchorStartLocal: "2026-06-04T09:00:00+08:00",
      anchorEndLocal: "2026-06-06T08:00:00+08:00",
      expectedRowCount: 48,
      requestedHours: 48,
      minRequestHours: 48,
      recommendedRequestHours: 54,
      requiredForecastDays: 3,
      requestStartLocal: "2026-06-04T00:00:00+08:00",
      requestEndLocal: "2026-06-06T23:00:00+08:00",
      providerCoverageVersion: "rolling-provider-coverage-v2",
      coverageRule: "forecast_hours_with_buffer",
      partialData: false,
    });
    expect(JSON.stringify(body)).not.toContain("qweather-secret");
    expect(JSON.stringify(body)).not.toContain("meteoblue-secret");
  });

  it("keeps QWeather and Open-Meteo confidence when meteoblue returns unexpected valid JSON", async () => {
    const { client, state } = await createFakeDatabaseClient();
    configureRealWeatherProviders(state);
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("qweather.example/v7/weather/now")) {
        return new Response(
          JSON.stringify({
            code: "200",
            now: {
              obsTime: "2026-05-20T00:00:00+08:00",
              temp: "13",
              feelsLike: "11",
              icon: "101",
              text: "多云",
              wind360: "120",
              windSpeed: "9",
              humidity: "82",
              pressure: "1008",
              vis: "22",
              cloud: "52",
              dew: "10",
            },
          }),
        );
      }
      if (url.includes("qweather.example/v7/weather/")) {
        return new Response(
          JSON.stringify(
            url.includes("7d") ? buildQWeatherDailyPayload() : buildQWeatherHourlyPayload(),
          ),
        );
      }
      if (url.includes("api.open-meteo.com/v1/forecast")) {
        return new Response(JSON.stringify(buildOpenMeteoPayload()));
      }
      if (url.includes("my.meteoblue.com/packages/basic-1h_clouds-1h")) {
        return new Response(JSON.stringify({ metadata: { name: "basic-1h_clouds-1h" } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }

      throw new Error(`unexpected test URL: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    app = buildApiServer({
      dbClient: client,
      authConfig: forecastTestAuthConfig,
      env: {
        ...process.env,
        NODE_ENV: "development",
        ENABLE_ASTRO_SERVICE: "false",
      },
      logger: false,
    });

    const response = await app.inject({
      method: "POST",
      url: "/forecast/calculate",
      payload: {
        ...validPayload,
        startDateTime: "2026-05-20T00:00:00+08:00",
        target: "general",
        horizon: "48h",
      },
    });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(body.weatherDataMode).toBe("real");
    expect(body.weatherFusionSummary.confidenceLevel).not.toBe("low");
    expect(body.weatherFusionSummary.confidenceByTarget.general).toBeGreaterThanOrEqual(0.55);
    expect(
      body.weatherSourceSummaries.find(
        (summary: { providerCode: string }) => summary.providerCode === "meteoblue",
      ),
    ).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain("meteoblue-secret");
  });

  it("never enables meteoblue even after legacy config is updated", async () => {
    const { client, state } = await createFakeDatabaseClient();
    configureRealWeatherProviders(state);
    const meteoblueProvider = state.providers.get("weather:meteoblue");
    state.providers.set("weather:meteoblue", {
      ...meteoblueProvider,
      enabled: true,
      updatedAt: new Date("2026-05-20T00:00:00.000Z"),
      configJson: {
        ...(meteoblueProvider.configJson ?? {}),
        realCallEnabled: true,
        baseUrl: "https://my.meteoblue.com",
        packages: "basic-1h,clouds-1h",
      },
      secretJson: { apiKey: "old-meteoblue-secret" },
    });
    let meteoblueCalls = 0;
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("qweather.example/v7/weather/now")) {
        return new Response(
          JSON.stringify({
            code: "200",
            now: {
              obsTime: "2026-05-20T00:00:00+08:00",
              temp: "13",
              feelsLike: "11",
              icon: "101",
              text: "多云",
              wind360: "120",
              windSpeed: "9",
              humidity: "82",
              pressure: "1008",
              vis: "22",
              cloud: "52",
              dew: "10",
            },
          }),
        );
      }
      if (url.includes("qweather.example/v7/weather/")) {
        return new Response(
          JSON.stringify(
            url.includes("7d") ? buildQWeatherDailyPayload() : buildQWeatherHourlyPayload(),
          ),
        );
      }
      if (url.includes("api.open-meteo.com/v1/forecast")) {
        return new Response(JSON.stringify(buildOpenMeteoPayload()));
      }
      if (url.includes("my.meteoblue.com/packages/basic-1h_clouds-1h")) {
        meteoblueCalls += 1;
        if (url.includes("apikey=old-meteoblue-secret")) {
          return new Response(JSON.stringify({ error: "Invalid API key" }), {
            status: 401,
            headers: {
              "Content-Type": "application/json",
            },
          });
        }
        return new Response(JSON.stringify(buildMeteobluePayload()));
      }

      throw new Error(`unexpected test URL: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    app = buildApiServer({
      dbClient: client,
      authConfig: forecastTestAuthConfig,
      env: {
        ...process.env,
        NODE_ENV: "development",
        ENABLE_ASTRO_SERVICE: "false",
      },
      logger: false,
    });

    const firstResponse = await app.inject({
      method: "POST",
      url: "/forecast/calculate",
      payload: {
        ...validPayload,
        startDateTime: "2026-05-20T00:00:00+08:00",
        target: "general",
        horizon: "48h",
      },
    });
    const firstBody = firstResponse.json();
    expect(firstResponse.statusCode).toBe(200);
    expect(
      firstBody.weatherSourceSummaries.find(
        (summary: { providerCode: string }) => summary.providerCode === "meteoblue",
      ),
    ).toBeUndefined();

    state.providers.set("weather:meteoblue", {
      ...meteoblueProvider,
      enabled: true,
      updatedAt: new Date("2026-05-25T00:00:00.000Z"),
      configJson: {
        ...(meteoblueProvider.configJson ?? {}),
        realCallEnabled: true,
        baseUrl: "https://my.meteoblue.com",
        packages: "basic-1h,clouds-1h",
      },
      secretJson: { apiKey: "new-meteoblue-secret" },
    });

    const secondResponse = await app.inject({
      method: "POST",
      url: "/forecast/calculate",
      payload: {
        ...validPayload,
        startDateTime: "2026-05-20T00:00:00+08:00",
        target: "general",
        horizon: "48h",
      },
    });
    const secondBody = secondResponse.json();

    expect(secondResponse.statusCode).toBe(200);
    expect(meteoblueCalls).toBe(0);
    expect(
      fetchMock.mock.calls.some((call) => String(call[0]).includes("apikey=new-meteoblue-secret")),
    ).toBe(false);
    expect(
      secondBody.weatherSourceSummaries.find(
        (summary: { providerCode: string }) => summary.providerCode === "meteoblue",
      ),
    ).toBeUndefined();
    expect(secondBody.weatherFusionSummary).toMatchObject({});
    expect(JSON.stringify(secondBody)).not.toContain("new-meteoblue-secret");
    expect(JSON.stringify(secondBody)).not.toContain("old-meteoblue-secret");
  });

  it("returns multi-day windows for a 7 day astro calculation without real network calls", async () => {
    const fetchMock = vi.fn(() => {
      throw new Error("real network calls are disabled in forecast tests");
    });
    vi.stubGlobal("fetch", fetchMock);
    app = buildApiServer({ authConfig: forecastTestAuthConfig, logger: false });

    const response = await app.inject({
      method: "POST",
      url: "/forecast/calculate",
      payload: {
        ...validPayload,
        // The Galactic Center can stay below the horizon all night in winter.
        startDateTime: "2026-06-16T00:00:00+08:00",
        horizon: "7d",
        target: "astro",
      },
    });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(body.targetDates.length).toBeGreaterThanOrEqual(7);
    expect(body.dailySummaries.length).toBeGreaterThanOrEqual(7);
    expect(
      body.bestWindows.filter((window: { label: string }) => window.label.startsWith("天文黑夜"))
        .length,
    ).toBeGreaterThan(1);
    expect(body.astroAnalysis.milkyWayCandidateWindows.length).toBeGreaterThan(1);
    expect(
      body.astroAnalysis.recommendedMilkyWayWindows.every((window: { date: string }) => {
        const daily = body.astroAnalysis.dailyAstro.find(
          (day: { date: string }) => day.date === window.date,
        );
        return daily?.astroShootable === true && daily.weatherBlockers.length === 0;
      }),
    ).toBe(true);
    expect(body.astroDataSourceLabelZh).toBe("简化本地估算");
    expect(body.dataNotice).toContain("天文数据：简化本地估算");
  });

  it("uses astro-service output for target astro when enabled", async () => {
    const calculateMock = vi.fn((input: AstroServiceCalculateInput) =>
      Promise.resolve(buildAstroServiceResponse(input)),
    );
    const astroServiceClient: AstroServiceClientLike = {
      calculate: calculateMock,
    };
    app = buildApiServer({
      authConfig: forecastTestAuthConfig,
      astroServiceClient,
      env: {
        ...process.env,
        ENABLE_ASTRO_SERVICE: "true",
        ASTRO_SERVICE_URL: "http://127.0.0.1:4100",
      },
      logger: false,
    });

    const response = await app.inject({
      method: "POST",
      url: "/forecast/calculate",
      payload: {
        ...validPayload,
        elevationMeters: 1860,
        elevationSource: "manual",
        target: "astro",
      },
    });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(calculateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        latitudeWgs84: validPayload.latitudeWgs84,
        longitudeWgs84: validPayload.longitudeWgs84,
        elevationMeters: 1860,
        timezone: "Asia/Shanghai",
        horizon: "48h",
        startDateTime: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
      }),
    );
    expect(body.astroDataSourceLabelZh).toBe("本地天文服务计算");
    expect(body.dataNotice).toContain("天文数据：本地天文服务计算");
    expect(body.astroCalculationBasis).toMatchObject({
      ephemerisFileName: "de421.bsp",
      coordinateSystem: "WGS84",
      timezone: "Asia/Shanghai",
    });
    expect(body.astroSummaries[0]).toMatchObject({
      moonIllumination: 0.36,
      moonset: expect.stringMatching(/T00:28:00\+08:00$/),
      milkyWayCalculationPrecision: "skyfield",
    });
    expect(body.astroAnalysis.recommendedMilkyWayWindows[0]).toMatchObject({
      labelZh: "推荐银河窗口",
      directionZh: "东南方",
    });
  });

  it("uses a local skyline without enabling the ephemeris and keeps missing directions unknown", async () => {
    const horizon: (number | null)[] = Array(360).fill(20);
    horizon[0] = null;
    const calculate = vi.fn(async (input: AstroServiceCalculateInput) => buildAstroServiceResponse(input));
    const region = {
      available: true, elevationMeters: 1850, minElevation1km: 1300, minElevation3km: 900,
      minElevation5km: 600, maxElevation5km: 1900, avgElevation5km: 1450,
      sampleCount: 1200, validSampleCount: 1200, datasetVersion: "national",
      landscape: {
        grid: Array(10201).fill(1850), profile: Array(401).fill(1850),
        bounds: [30, 118, 31, 119] as [number,number,number,number],
        valley: { latitude:30.1, longitude:118.16, z:600, distance:3300 },
        valleyBearing:180, ridgeBearing:296, nearRelief:150, relief10km:1500,
        relief20km:null, horizon, raySamples:377,
      },
    };
    app = buildApiServer({
      authConfig: forecastTestAuthConfig,
      astroServiceClient: {calculate, queryTerrainRegion:async () => region},
      env: {...process.env,ENABLE_ASTRO_SERVICE:"false",ENABLE_TERRAIN_DEM:"true",ASTRO_SERVICE_URL:"http://terrain:4100"},
      logger:false,
    });
    const response = await app.inject({method:"POST",url:"/forecast/calculate",payload:{...validPayload,target:"general"}});
    expect(response.statusCode).toBe(200);
    expect(calculate).not.toHaveBeenCalled();
    const {terrainAnalysis} = response.json<ForecastCalculationResult>();
    expect(terrainAnalysis.terrainProfile).toMatchObject({elevationMeters:1850,elevationConfidence:"medium"});
    expect(terrainAnalysis.horizonProfile.directionSamples).toEqual(expect.arrayContaining([
      expect.objectContaining({target:"sunrise",obstructionLevel:"obstructed",datasetVersion:"national"}),
      expect.objectContaining({target:"sunset",obstructionLevel:"obstructed"}),
    ]));
    const assess = (azimuth:number) => resolveMilkyWayTerrainHorizonAssessment({
      terrainAnalysis,window:{galacticCenterAzimuth:azimuth,galacticCenterAltitude:12},
    });
    expect(assess(15).obstructionLevel).toBe("obstructed");
    expect(assess(359.9).obstructionLevel).toBe("unknown");
    vi.stubGlobal("fetch",vi.fn(async () => Response.json(region)));
    try {
      const map = await app.inject({method:"POST",url:"/maps/profile",payload:{latitude:30.13,longitude:118.16}});
      expect(map.statusCode).toBe(200);
      expect(map.json().local).toMatchObject({elevationMeters:1850,validRays:359,valleyBearing:180,validSamples:1200,low:600,high:1900,seaLevelPatch:false});
      expect(map.json().profile).toHaveLength(401);
      const verify = () => app!.inject({method:"POST",url:"/maps/profile?mode=verify",payload:{latitude:30.13,longitude:118.16}});
      expect((await verify()).json()).toEqual({
        pointRegion:expect.objectContaining({province:"安徽省",city:"黄山市",district:"黄山区"}),
        dataset:"national",elevation:1850,low:600,high:1900,nearRelief:150,ridgeBearing:296,rays:359,
      });
      region.elevationMeters=8;
      region.minElevation5km=0;
      region.landscape.grid.fill(0, 0, 1500);
      expect((await verify()).json()).toMatchObject({seaLevelPatch:true,elevation:8,low:0});
      region.validSampleCount=1100;
      expect((await verify()).statusCode).toBe(503);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("populates real regional terrain for cloud-sea forecasts and synchronizes its summary", async () => {
    const queryTerrainRegion = vi.fn(async () => ({
      available: true,
      elevationMeters: 1850,
      minElevation1km: 1000,
      minElevation3km: 600,
      minElevation5km: 400,
      maxElevation5km: 1900,
      avgElevation5km: 1100,
      sampleCount: 1200,
      validSampleCount: 1200,
      datasetName: "Active DEM",
      datasetVersion: "v2",
    }));
    app = buildApiServer({
      authConfig: forecastTestAuthConfig,
      astroServiceClient: {
        calculate: async (input) => buildAstroServiceResponse(input),
        queryTerrainRegion,
      },
      env: {
        ...process.env,
        ENABLE_ASTRO_SERVICE: "true",
        ASTRO_SERVICE_URL: "http://127.0.0.1:4100",
      },
      logger: false,
    });
    const response = await app.inject({
      method: "POST",
      url: "/forecast/calculate",
      payload: validPayload,
    });
    expect(response.statusCode).toBe(200);
    expect(queryTerrainRegion).toHaveBeenCalledOnce();
    const body = response.json();
    expect(body.terrainAnalysis.terrainProfile).toMatchObject({
      minElevation1km: 1000,
      minElevation5km: 400,
      elevationMeters:1850,
      elevationSource:"dem",
      localReliefMeters: 1450,
      regionalEvidence: { source: "dem", datasetName: "Active DEM" },
    });
    expect(body.terrainAnalysis.terrainProfile.samples).toBeUndefined();
    expect(body.terrainSummary.minElevation5km).toBe(400);
    expect(body.terrainSummary.isMock).toBe(false);
    expect(body.terrainSummary.regionalEvidence).toEqual(
      body.terrainAnalysis.terrainProfile.regionalEvidence,
    );
  });

  it("enriches astro terrain horizon scoring with available local DEM profiles", async () => {
    const calculateMock = vi.fn((input: AstroServiceCalculateInput) => {
      const response = buildAstroServiceResponse(input);
      return Promise.resolve({
        ...response,
        milkyWay: {
          ...response.milkyWay,
          recommendedWindows: response.milkyWay.recommendedWindows.map((window) => ({
            ...window,
            bestAzimuth: 146,
          })),
        },
      });
    });
    const queryTerrainDemProfileMock = vi.fn(async () => buildTerrainDemProfileResponse());
    const astroServiceClient: AstroServiceClientLike = {
      calculate: calculateMock,
      queryTerrainDemProfile: queryTerrainDemProfileMock,
    };
    app = buildApiServer({
      authConfig: forecastTestAuthConfig,
      astroServiceClient,
      env: {
        ...process.env,
        ENABLE_ASTRO_SERVICE: "true",
        ASTRO_SERVICE_URL: "http://127.0.0.1:4100",
      },
      logger: false,
    });

    const response = await app.inject({
      method: "POST",
      url: "/forecast/calculate",
      payload: {
        ...validPayload,
        elevationMeters: 1860,
        elevationSource: "manual",
        target: "astro",
      },
    });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(queryTerrainDemProfileMock).toHaveBeenCalledWith(
      expect.objectContaining({
        latitudeWgs84: validPayload.latitudeWgs84,
        longitudeWgs84: validPayload.longitudeWgs84,
        observerElevationMeters: 1860,
        target: "milky_way",
        targetAzimuthDegrees: 146,
        targetAltitudeDegrees: 31,
        maxDistanceMeters: 30000,
        sampleIntervalMeters: 250,
      }),
    );
    expect(body.terrainAnalysis).toMatchObject({
      dataSource: "dem",
      dataSourceLabelZh: "方向地形剖面",
      isMock: false,
    });
    expect(body.terrainAnalysis.horizonProfile.directionSamples[0]).toMatchObject({
      target: "milky_way",
      dataSource: "dem_raster",
      dataSourceLabelZh: "方向地形剖面",
      sampleCount: 120,
      validSampleCount: 118,
      datasetVersion: "test-dem-v1",
      terrainDemCoverage: expect.objectContaining({
        requiredTileId: "Copernicus_DSM_COG_30_N30_00_E118_00_DEM",
        status: "available",
      }),
    });
    expect(body.terrainSummary.directionSamples).toEqual(
      body.terrainAnalysis.horizonProfile.directionSamples,
    );
    expect(body.terrainSummary.isMock).toBe(body.terrainAnalysis.isMock);
    expect(
      body.terrainAnalysis.horizonProfile.directionSamples.filter(
        (sample: { target?: string | null }) => sample.target === "milky_way",
      ),
    ).toHaveLength(1);
    expect(body.astroAnalysis.terrainHorizonAssessment).toMatchObject({
      obstructionLevel: "obstructed",
      confidence: "high",
      dataSource: "dem_raster",
      dataSourceLabelZh: "方向地形剖面",
      directionSample: expect.objectContaining({
        dataSource: "dem_raster",
        observerElevationMeters: 1860,
        datasetYear: 2026,
      }),
      professionalDiagnostics: expect.objectContaining({
        sampleCount: 120,
        validSampleCount: 118,
        maxSampleDistanceMeters: 30000,
        datasetVersion: "test-dem-v1",
        terrainDemCoverage: expect.objectContaining({
          requiredTileId: "Copernicus_DSM_COG_30_N30_00_E118_00_DEM",
          status: "available",
        }),
      }),
    });
  });

  it("keeps missing DEM coverage diagnostic without treating terrain as clear", async () => {
    const calculateMock = vi.fn((input: AstroServiceCalculateInput) => {
      const response = buildAstroServiceResponse(input);
      return Promise.resolve({
        ...response,
        milkyWay: {
          ...response.milkyWay,
          recommendedWindows: response.milkyWay.recommendedWindows.map((window) => ({
            ...window,
            bestAzimuth: 146,
          })),
        },
      });
    });
    const queryTerrainDemProfileMock = vi.fn(async () =>
      buildTerrainDemProfileResponse({
        available: false,
        dataAvailable: false,
        unavailableReason: "terrain_dem_out_of_bounds",
        horizonAltitudeDegrees: undefined,
        obstructionClearanceDegrees: undefined,
        obstructionLevel: "unknown",
        confidence: "low",
        sampleCount: 0,
        validSampleCount: 0,
        maxObstructionSample: undefined,
        profileSamples: [],
        demCoverage: {
          requiredTileId: "Copernicus_DSM_COG_30_N30_00_E118_00_DEM",
          status: "missing",
          coveredByActiveDataset: false,
          tileFileExists: false,
          tileMetadataExists: false,
          sourceName: "Copernicus DEM GLO-90 COG",
          datasetName: "Copernicus DEM GLO-90",
          datasetVersion: "2021",
          datasetYear: 2021,
          resolutionMeters: 90,
          localPath:
            "/app/data/terrain-dem/incoming/Copernicus_DSM_COG_30_N30_00_E118_00_DEM/Copernicus_DSM_COG_30_N30_00_E118_00_DEM.tif",
          noteZh: "当前激活 DEM 未覆盖该坐标；需要补充 DEM 瓦片。",
        },
      }),
    );
    const astroServiceClient: AstroServiceClientLike = {
      calculate: calculateMock,
      queryTerrainDemProfile: queryTerrainDemProfileMock,
    };
    app = buildApiServer({
      authConfig: forecastTestAuthConfig,
      astroServiceClient,
      env: {
        ...process.env,
        ENABLE_ASTRO_SERVICE: "true",
        ASTRO_SERVICE_URL: "http://127.0.0.1:4100",
      },
      logger: false,
    });

    const response = await app.inject({
      method: "POST",
      url: "/forecast/calculate",
      payload: {
        ...validPayload,
        target: "astro",
      },
    });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(body.terrainAnalysis).toMatchObject({
      dataSourceLabelZh: "方向地形覆盖诊断",
      honestyNoteZh: "方向地形数据不足；缺少可用剖面时不按无遮挡处理。",
    });
    expect(body.astroAnalysis.terrainHorizonAssessment).toMatchObject({
      obstructionLevel: "unknown",
      confidence: "low",
      dataSource: "dem_raster",
      unavailableReason: "terrain_dem_out_of_bounds",
      professionalDiagnostics: expect.objectContaining({
        terrainDemCoverage: expect.objectContaining({
          requiredTileId: "Copernicus_DSM_COG_30_N30_00_E118_00_DEM",
          status: "missing",
          coveredByActiveDataset: false,
        }),
      }),
    });
    expect(body.astroAnalysis.terrainHorizonAssessment.obstructionClearanceDegrees).toBeNull();
  });

  it("queries sunrise and sunset terrain DEM profiles for glow forecasts", async () => {
    const calculateMock = vi.fn((input: AstroServiceCalculateInput) =>
      Promise.resolve(buildAstroServiceResponse(input)),
    );
    const queryTerrainDemProfileMock = vi.fn(
      async (input: AstroServiceTerrainDemProfileQueryInput) =>
        buildTerrainDemProfileResponseForInput(input),
    );
    const astroServiceClient: AstroServiceClientLike = {
      calculate: calculateMock,
      queryTerrainDemProfile: queryTerrainDemProfileMock,
    };
    app = buildApiServer({
      authConfig: forecastTestAuthConfig,
      astroServiceClient,
      env: {
        ...process.env,
        ENABLE_ASTRO_SERVICE: "true",
        ASTRO_SERVICE_URL: "http://127.0.0.1:4100",
      },
      logger: false,
    });

    const response = await app.inject({
      method: "POST",
      url: "/forecast/calculate",
      payload: {
        ...validPayload,
        target: "glow",
      },
    });
    const body = response.json();
    const targets = queryTerrainDemProfileMock.mock.calls.map(
      ([input]) => (input as AstroServiceTerrainDemProfileQueryInput).target,
    );

    expect(response.statusCode).toBe(200);
    expect(targets).toEqual(["sunrise", "sunset"]);
    expect(queryTerrainDemProfileMock).toHaveBeenCalledWith(
      expect.objectContaining({
        target: "sunrise",
        targetAzimuthDegrees: 67.2,
        targetAltitudeDegrees: 1,
      }),
    );
    expect(queryTerrainDemProfileMock).toHaveBeenCalledWith(
      expect.objectContaining({
        target: "sunset",
        targetAzimuthDegrees: 292.8,
        targetAltitudeDegrees: 1,
      }),
    );
    expect(
      body.terrainAnalysis.horizonProfile.directionSamples.map(
        (sample: { target?: string; lightPathRole?: string }) => [
          sample.target,
          sample.lightPathRole,
        ],
      ),
    ).toEqual([
      ["sunrise", "sunrise_low_angle"],
      ["sunset", "sunset_low_angle"],
    ]);
    expect(body.scores.sunriseGlow.score).toBeLessThan(70);
    expect(body.scores.sunsetGlow.score).toBeLessThan(70);
  });

  it("collects sunrise, sunset, and Milky Way terrain DEM targets for general forecasts", async () => {
    const calculateMock = vi.fn((input: AstroServiceCalculateInput) => {
      const response = buildAstroServiceResponse(input);
      return Promise.resolve({
        ...response,
        milkyWay: {
          ...response.milkyWay,
          candidateWindows: response.milkyWay.candidateWindows.map((window) => ({
            ...window,
            bestAzimuth: 146,
          })),
          recommendedWindows: response.milkyWay.recommendedWindows.map((window) => ({
            ...window,
            bestAzimuth: 146,
          })),
        },
      });
    });
    const queryTerrainDemProfileMock = vi.fn(
      async (input: AstroServiceTerrainDemProfileQueryInput) =>
        buildTerrainDemProfileResponseForInput(input),
    );
    const astroServiceClient: AstroServiceClientLike = {
      calculate: calculateMock,
      queryTerrainDemProfile: queryTerrainDemProfileMock,
    };
    app = buildApiServer({
      authConfig: forecastTestAuthConfig,
      astroServiceClient,
      env: {
        ...process.env,
        ENABLE_ASTRO_SERVICE: "true",
        ASTRO_SERVICE_URL: "http://127.0.0.1:4100",
      },
      logger: false,
    });

    const response = await app.inject({
      method: "POST",
      url: "/forecast/calculate",
      payload: {
        ...validPayload,
        target: "general",
      },
    });
    const body = response.json();
    const targets = queryTerrainDemProfileMock.mock.calls.map(
      ([input]) => (input as AstroServiceTerrainDemProfileQueryInput).target,
    );

    expect(response.statusCode).toBe(200);
    expect(new Set(targets)).toEqual(new Set(["sunrise", "sunset", "milky_way"]));
    expect(
      body.terrainAnalysis.horizonProfile.directionSamples.map(
        (sample: { target?: string; sourceWindowKey?: string }) => [
          sample.target,
          sample.sourceWindowKey,
        ],
      ),
    ).toEqual(
      expect.arrayContaining([
        ["sunrise", expect.stringContaining("sunrise:")],
        ["sunset", expect.stringContaining("sunset:")],
        ["milky_way", expect.stringContaining("recommended_milky_way:")],
      ]),
    );
  });

  it("caps and deduplicates directional terrain DEM targets by horizon", async () => {
    const calculateMock = vi.fn((input: AstroServiceCalculateInput) =>
      Promise.resolve(buildMultiDayAstroServiceResponse(input, 7)),
    );
    const queryTerrainDemProfileMock = vi.fn(
      async (input: AstroServiceTerrainDemProfileQueryInput) =>
        buildTerrainDemProfileResponseForInput(input),
    );
    const astroServiceClient: AstroServiceClientLike = {
      calculate: calculateMock,
      queryTerrainDemProfile: queryTerrainDemProfileMock,
    };
    app = buildApiServer({
      authConfig: forecastTestAuthConfig,
      astroServiceClient,
      env: {
        ...process.env,
        ENABLE_ASTRO_SERVICE: "true",
        ASTRO_SERVICE_URL: "http://127.0.0.1:4100",
      },
      logger: false,
    });

    const response = await app.inject({
      method: "POST",
      url: "/forecast/calculate",
      payload: {
        ...validPayload,
        target: "general",
        horizon: "72h",
        startDateTime: "2026-05-20T00:00:00+08:00",
      },
    });
    const calls = queryTerrainDemProfileMock.mock.calls.map(
      ([input]) => input as AstroServiceTerrainDemProfileQueryInput,
    );
    const stableKeys = calls.map(
      (input) =>
        `${input.target}:${
          typeof input.targetAzimuthDegrees === "number"
            ? input.targetAzimuthDegrees.toFixed(1)
            : "unknown"
        }:${input.targetAltitudeDegrees ?? "unknown"}`,
    );

    expect(response.statusCode).toBe(200);
    expect(calls).toHaveLength(8);
    expect(new Set(stableKeys).size).toBe(stableKeys.length);
    expect(calls.some((input) => input.target === "sunrise")).toBe(true);
    expect(calls.some((input) => input.target === "sunset")).toBe(true);
    expect(calls.some((input) => input.target === "milky_way")).toBe(true);
  });

  it("keeps forecast calculation successful when one directional DEM profile fails", async () => {
    const calculateMock = vi.fn((input: AstroServiceCalculateInput) =>
      Promise.resolve(buildAstroServiceResponse(input)),
    );
    const queryTerrainDemProfileMock = vi.fn(
      async (input: AstroServiceTerrainDemProfileQueryInput) => {
        if (input.target === "sunrise") {
          throw new Error("terrain profile unavailable");
        }
        return buildTerrainDemProfileResponseForInput(input);
      },
    );
    const astroServiceClient: AstroServiceClientLike = {
      calculate: calculateMock,
      queryTerrainDemProfile: queryTerrainDemProfileMock,
    };
    app = buildApiServer({
      authConfig: forecastTestAuthConfig,
      astroServiceClient,
      env: {
        ...process.env,
        ENABLE_ASTRO_SERVICE: "true",
        ASTRO_SERVICE_URL: "http://127.0.0.1:4100",
      },
      logger: false,
    });

    const response = await app.inject({
      method: "POST",
      url: "/forecast/calculate",
      payload: {
        ...validPayload,
        target: "glow",
      },
    });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(queryTerrainDemProfileMock).toHaveBeenCalledTimes(2);
    expect(
      body.terrainAnalysis.horizonProfile.directionSamples.map(
        (sample: { target?: string }) => sample.target,
      ),
    ).toEqual(["sunset"]);
  });

  it("attaches a safe calibration hint for general forecast when enough labels exist", async () => {
    const fetchMock = vi.fn(() => {
      throw new Error("real network calls are disabled in forecast tests");
    });
    vi.stubGlobal("fetch", fetchMock);
    const { client, state } = await createFakeDatabaseClient();
    state.calibrationStats.set("spot:photo-spot-0:general:deterministic_rules_v1", {
      id: "calibration-stats-general",
      spotId: "photo-spot-0",
      locationKey: "spot:photo-spot-0",
      locationName: "测试机位",
      target: "general",
      ruleVersion: "deterministic_rules_v1",
      sampleCount: 12,
      labeledCount: 12,
      successCount: 8,
      partialCount: 2,
      failCount: 2,
      hitCount: 8,
      partialHitCount: 2,
      falsePositiveCount: 1,
      falseNegativeCount: 0,
      truePositiveCount: 6,
      trueNegativeCount: 2,
      hitRate: 0.75,
      falsePositiveRate: 0.083,
      falseNegativeRate: 0,
      whiteoutFalsePositiveRate: 0,
      bestWindowHitRate: 0.7,
      recommendedTripHitRate: 0.8,
      updatedAt: new Date("2026-05-01T00:00:00.000Z"),
      summaryJson: {},
    });
    app = buildApiServer({ dbClient: client, authConfig: forecastTestAuthConfig, logger: false });

    const response = await app.inject({
      method: "POST",
      url: "/forecast/calculate",
      payload: {
        ...validPayload,
        target: "general",
        photoSpotId: "photo-spot-0",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().calibrationHint).toMatchObject({
      confidenceAdjustment: "slight_up",
      displayNoteZh: expect.stringContaining("历史校准"),
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("keeps general forecast working when calibration stats are missing", async () => {
    const fetchMock = vi.fn(() => {
      throw new Error("real network calls are disabled in forecast tests");
    });
    vi.stubGlobal("fetch", fetchMock);
    const { client } = await createFakeDatabaseClient();
    app = buildApiServer({ dbClient: client, authConfig: forecastTestAuthConfig, logger: false });

    const response = await app.inject({
      method: "POST",
      url: "/forecast/calculate",
      payload: {
        ...validPayload,
        target: "general",
        photoSpotId: "photo-spot-without-stats",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().calibrationHint).toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("normalizes supported astro target aliases before calling astro-service", async () => {
    const calculateMock = vi.fn((input: AstroServiceCalculateInput) =>
      Promise.resolve(buildAstroServiceResponse(input)),
    );
    const astroServiceClient: AstroServiceClientLike = {
      calculate: calculateMock,
    };
    app = buildApiServer({
      authConfig: forecastTestAuthConfig,
      astroServiceClient,
      env: {
        ...process.env,
        ENABLE_ASTRO_SERVICE: "enabled",
        ASTRO_SERVICE_URL: "http://127.0.0.1:4100",
      },
      logger: false,
    });

    for (const target of ["星空银河", "milky_way", "stars"]) {
      const response = await app.inject({
        method: "POST",
        url: "/forecast/calculate",
        payload: {
          ...validPayload,
          horizon: "24h",
          target,
        },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        target: "astro",
        astroDataSourceLabelZh: "本地天文服务计算",
      });
    }

    expect(calculateMock).toHaveBeenCalledTimes(3);
  });

  it("treats target general with an astro scenario as an astro calculation", async () => {
    const calculateMock = vi.fn((input: AstroServiceCalculateInput) =>
      Promise.resolve(buildAstroServiceResponse(input)),
    );
    const astroServiceClient: AstroServiceClientLike = {
      calculate: calculateMock,
    };
    app = buildApiServer({
      authConfig: forecastTestAuthConfig,
      astroServiceClient,
      env: {
        ...process.env,
        ENABLE_ASTRO_SERVICE: "1",
        ASTRO_SERVICE_URL: "http://127.0.0.1:4100",
      },
      logger: false,
    });

    const response = await app.inject({
      method: "POST",
      url: "/forecast/calculate",
      payload: {
        ...validPayload,
        target: "general",
        scenario: "astro",
        timezone: "Asia/Shanghai",
        elevationMeters: 1800,
      },
    });

    expect(response.statusCode).toBe(200);
    expect(calculateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        elevationMeters: 1800,
        timezone: "Asia/Shanghai",
      }),
    );
    expect(response.json()).toMatchObject({
      target: "astro",
      astroDataSourceLabelZh: "本地天文服务计算",
    });
  });

  it("returns a stable Chinese error when enabled astro-service is unavailable", async () => {
    const astroServiceClient: AstroServiceClientLike = {
      calculate: vi.fn(() =>
        Promise.reject(
          new AstroServiceClientError("unavailable", astroServiceUnavailableMessage, {
            url: "http://127.0.0.1:4100/astro/calculate",
            upstreamErrorName: "TypeError",
            upstreamErrorMessage: "fetch failed",
          }),
        ),
      ),
    };
    app = buildApiServer({
      authConfig: forecastTestAuthConfig,
      astroServiceClient,
      env: {
        ...process.env,
        ENABLE_ASTRO_SERVICE: "true",
        ASTRO_SERVICE_URL: "http://127.0.0.1:4100",
      },
      logger: false,
    });

    const response = await app.inject({
      method: "POST",
      url: "/forecast/calculate",
      payload: {
        ...validPayload,
        target: "astro",
      },
    });

    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({
      error: "astro_service_unavailable",
      message: astroServiceUnavailableMessage,
    });
    expect(response.body).not.toContain("stack");
    expect(response.body).not.toContain("TypeError");
  });

  it("returns a sanitized Chinese timeout error without leaking AbortError details", async () => {
    const astroServiceClient: AstroServiceClientLike = {
      calculate: vi.fn(() =>
        Promise.reject(
          new AstroServiceClientError("timeout", astroServiceTimeoutMessage, {
            url: "http://127.0.0.1:4100/astro/calculate",
            elapsedMs: 8011,
            timeoutMs: 8000,
            timedOut: true,
            upstreamErrorName: "AbortError",
            upstreamErrorMessage: "This operation was aborted",
          }),
        ),
      ),
    };
    app = buildApiServer({
      authConfig: forecastTestAuthConfig,
      astroServiceClient,
      env: {
        ...process.env,
        ENABLE_ASTRO_SERVICE: "true",
        ASTRO_SERVICE_URL: "http://127.0.0.1:4100",
        ASTRO_SERVICE_TIMEOUT_MS: "8000",
      },
      logger: false,
    });

    const response = await app.inject({
      method: "POST",
      url: "/forecast/calculate",
      payload: {
        ...validPayload,
        target: "astro",
      },
    });

    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({
      error: "astro_service_timeout",
      message: astroServiceTimeoutMessage,
    });
    expect(response.body).not.toContain("stack");
    expect(response.body).not.toContain("AbortError");
    expect(response.body).not.toContain("This operation was aborted");
  });

  it("retries a transient astro-service timeout and returns the recovered forecast", async () => {
    const calculateMock = vi.fn((input: AstroServiceCalculateInput) => {
      if (calculateMock.mock.calls.length === 1) {
        return Promise.reject(
          new AstroServiceClientError("timeout", astroServiceTimeoutMessage, {
            url: "http://127.0.0.1:4100/astro/calculate",
            elapsedMs: 8011,
            timeoutMs: 8000,
            timedOut: true,
          }),
        );
      }
      return Promise.resolve(buildAstroServiceResponse(input));
    });
    app = buildApiServer({
      authConfig: forecastTestAuthConfig,
      astroServiceClient: {
        calculate: calculateMock,
      },
      env: {
        ...process.env,
        ENABLE_ASTRO_SERVICE: "true",
        ASTRO_SERVICE_URL: "http://127.0.0.1:4100",
        FORECAST_CALCULATE_RETRY_BASE_DELAY_MS: "0",
      },
      logger: false,
    });

    const response = await app.inject({
      method: "POST",
      url: "/forecast/calculate",
      payload: {
        ...validPayload,
        target: "astro",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(calculateMock).toHaveBeenCalledTimes(2);
    expect(response.json()).toMatchObject({
      target: "astro",
    });
  });

  it("serves same-key stale forecast data after transient retry exhaustion", async () => {
    const dateNow = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-05-20T00:00:00+08:00"));
    const calculateMock = vi.fn((input: AstroServiceCalculateInput) => {
      if (calculateMock.mock.calls.length === 1) {
        return Promise.resolve(buildAstroServiceResponse(input));
      }
      return Promise.reject(
        new AstroServiceClientError("timeout", astroServiceTimeoutMessage, {
          url: "http://127.0.0.1:4100/astro/calculate",
          elapsedMs: 8011,
          timeoutMs: 8000,
          timedOut: true,
        }),
      );
    });
    app = buildApiServer({
      authConfig: forecastTestAuthConfig,
      astroServiceClient: {
        calculate: calculateMock,
      },
      env: {
        ...process.env,
        ENABLE_ASTRO_SERVICE: "true",
        ASTRO_SERVICE_URL: "http://127.0.0.1:4100",
        FORECAST_CALCULATE_CACHE_TTL_MS: "1000",
        FORECAST_CALCULATE_STALE_IF_ERROR_TTL_MS: "1800000",
        FORECAST_CALCULATE_RETRY_BASE_DELAY_MS: "0",
      },
      logger: false,
    });
    const payload = {
      ...validPayload,
      target: "astro" as const,
      startDateTime: "2026-05-20T00:00:00+08:00",
    };

    const firstResponse = await app.inject({
      method: "POST",
      url: "/forecast/calculate",
      payload,
    });
    dateNow.mockReturnValue(Date.parse("2026-05-20T00:00:02+08:00"));
    const staleResponse = await app.inject({
      method: "POST",
      url: "/forecast/calculate",
      payload,
    });

    expect(firstResponse.statusCode).toBe(200);
    expect(staleResponse.statusCode).toBe(200);
    expect(staleResponse.headers["x-forecast-stale"]).toBe("1");
    expect(staleResponse.json()).toMatchObject({
      target: "astro",
      generatedAt: firstResponse.json().generatedAt,
      weatherDataFreshness: "stale",
      weatherEvidenceStatus: "stale",
      weatherEvidenceReasonZh:
        "本次实时天气请求失败，当前仅有旧缓存；旧缓存不能作为当前出发或拍摄结论。",
    });
    expect(calculateMock).toHaveBeenCalledTimes(4);
  });

  it("does not use stale forecast data for validation errors", async () => {
    const dateNow = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-05-20T00:00:00+08:00"));
    const calculateMock = vi.fn((input: AstroServiceCalculateInput) =>
      Promise.resolve(buildAstroServiceResponse(input)),
    );
    app = buildApiServer({
      authConfig: forecastTestAuthConfig,
      astroServiceClient: {
        calculate: calculateMock,
      },
      env: {
        ...process.env,
        ENABLE_ASTRO_SERVICE: "true",
        ASTRO_SERVICE_URL: "http://127.0.0.1:4100",
        FORECAST_CALCULATE_CACHE_TTL_MS: "1000",
        FORECAST_CALCULATE_STALE_IF_ERROR_TTL_MS: "1800000",
      },
      logger: false,
    });

    await app.inject({
      method: "POST",
      url: "/forecast/calculate",
      payload: {
        ...validPayload,
        target: "astro",
        startDateTime: "2026-05-20T00:00:00+08:00",
      },
    });
    dateNow.mockReturnValue(Date.parse("2026-05-20T00:00:02+08:00"));
    const invalidPayload: Record<string, unknown> = {
      ...validPayload,
      target: "astro",
    };
    delete invalidPayload.latitudeWgs84;

    const invalidResponse = await app.inject({
      method: "POST",
      url: "/forecast/calculate",
      payload: invalidPayload,
    });

    expect(invalidResponse.statusCode).toBe(400);
    expect(invalidResponse.json()).toMatchObject({
      error: "invalid_wgs84_coordinates",
    });
    expect(invalidResponse.headers["x-forecast-stale"]).toBeUndefined();
    expect(calculateMock).toHaveBeenCalledTimes(1);
  });

  it("returns a sanitized Chinese error when astro-service response shape is invalid", async () => {
    const astroServiceClient: AstroServiceClientLike = {
      calculate: vi.fn(() =>
        Promise.reject(
          new AstroServiceClientError("invalid_response", astroServiceInvalidResponseMessage, {
            url: "http://127.0.0.1:4100/astro/calculate",
            status: 200,
            responseBodyExcerpt: '{"forecastStart":"bad"}',
            upstreamErrorName: "ZodError",
            upstreamErrorMessage: "Required field missing",
          }),
        ),
      ),
    };
    app = buildApiServer({
      authConfig: forecastTestAuthConfig,
      astroServiceClient,
      env: {
        ...process.env,
        ENABLE_ASTRO_SERVICE: "true",
        ASTRO_SERVICE_URL: "http://127.0.0.1:4100",
      },
      logger: false,
    });

    const response = await app.inject({
      method: "POST",
      url: "/forecast/calculate",
      payload: {
        ...validPayload,
        target: "astro",
      },
    });

    expect(response.statusCode).toBe(502);
    expect(response.json()).toMatchObject({
      error: "astro_service_invalid_response",
      message: astroServiceInvalidResponseMessage,
    });
    expect(response.body).not.toContain("stack");
    expect(response.body).not.toContain("ZodError");
    expect(response.body).not.toContain("forecastStart");
  });

  it("returns a Chinese configuration error when enabled astro-service URL is missing", async () => {
    const astroServiceClient: AstroServiceClientLike = {
      calculate: vi.fn(() => {
        throw new Error("astro-service should not be called without ASTRO_SERVICE_URL");
      }),
    };
    app = buildApiServer({
      authConfig: forecastTestAuthConfig,
      astroServiceClient,
      env: {
        ...process.env,
        ENABLE_ASTRO_SERVICE: "true",
        ASTRO_SERVICE_URL: "",
      },
      logger: false,
    });

    const response = await app.inject({
      method: "POST",
      url: "/forecast/calculate",
      payload: {
        ...validPayload,
        target: "astro",
      },
    });

    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({
      error: "astro_service_url_missing",
      message: astroServiceUrlMissingMessage,
    });
    expect(astroServiceClient.calculate).not.toHaveBeenCalled();
    expect(response.body).not.toContain("stack");
  });

  it("returns a coordinate-specific Chinese error without stack traces", async () => {
    app = buildApiServer({
      authConfig: forecastTestAuthConfig,
      env: {
        ...process.env,
        ENABLE_ASTRO_SERVICE: "true",
      },
      logger: false,
    });
    const payloadWithoutLatitude: Record<string, unknown> = { ...validPayload };
    delete payloadWithoutLatitude.latitudeWgs84;

    const response = await app.inject({
      method: "POST",
      url: "/forecast/calculate",
      payload: {
        ...payloadWithoutLatitude,
        target: "astro",
      },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({
      error: "invalid_wgs84_coordinates",
      message: "当前地点缺少有效 WGS84 坐标，无法计算星空银河窗口。",
    });
    expect(response.body).not.toContain("stack");
  });

  it("exposes sanitized local astro-service debug status", async () => {
    app = buildApiServer({
      authConfig: forecastTestAuthConfig,
      env: {
        ...process.env,
        NODE_ENV: "development",
        ENABLE_ASTRO_SERVICE: "false",
        ASTRO_SERVICE_URL: "http://user:secret@localhost:4100?token=hidden",
        ASTRO_SERVICE_TIMEOUT_MS: "bad",
        JWT_SECRET: "dev-secret-that-should-not-appear-in-debug-output",
      },
      logger: false,
    });

    const response = await app.inject({
      method: "GET",
      url: "/debug/astro-service",
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      enabled: false,
      url: "http://127.0.0.1:4100",
      timeoutMs: 45000,
      healthOk: false,
      healthStatus: null,
    });
    expect(response.body).not.toContain("secret");
    expect(response.body).not.toContain("token=hidden");
    expect(response.body).not.toContain("JWT_SECRET");
  });

  it("relays safe astro-service health details in the local debug endpoint", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            ok: true,
            service: "astro-service",
            timezoneAvailable: true,
            defaultTimezone: "Asia/Shanghai",
            ephemerisAvailable: true,
            ephemerisFileName: "de421.bsp",
          }),
        ),
    );
    vi.stubGlobal("fetch", fetchMock);
    app = buildApiServer({
      authConfig: forecastTestAuthConfig,
      env: {
        ...process.env,
        NODE_ENV: "development",
        ENABLE_ASTRO_SERVICE: "true",
        ASTRO_SERVICE_URL: "http://user:secret@localhost:4100?token=hidden",
        ASTRO_SERVICE_TIMEOUT_MS: "bad",
        PHOTO_WEATHER_ENV_LOCAL_LOADED: "true",
        DATABASE_URL: "postgresql://user:password@localhost:15432/photo_weather_ai",
      },
      logger: false,
    });

    const response = await app.inject({
      method: "GET",
      url: "/debug/astro-service",
    });

    expect(response.statusCode).toBe(200);
    expect(fetchMock).toHaveBeenCalledWith(
      "http://127.0.0.1:4100/health",
      expect.objectContaining({ method: "GET" }),
    );
    expect(response.json()).toMatchObject({
      enabled: true,
      url: "http://127.0.0.1:4100",
      timeoutMs: 45000,
      healthOk: true,
      healthStatus: 200,
      timezoneAvailable: true,
      defaultTimezone: "Asia/Shanghai",
      ephemerisAvailable: true,
      ephemerisFileName: "de421.bsp",
      envSource: ".env.local",
    });
    expect(response.body).not.toContain("secret");
    expect(response.body).not.toContain("password");
    expect(response.body).not.toContain("token=hidden");
    expect(response.body).not.toContain("DATABASE_URL");
  });

  it("keeps target astro on an explicitly labeled simplified fallback when service is disabled", async () => {
    const astroServiceClient: AstroServiceClientLike = {
      calculate: vi.fn(() => {
        throw new Error("astro-service should not be called while disabled");
      }),
    };
    app = buildApiServer({
      authConfig: forecastTestAuthConfig,
      astroServiceClient,
      env: {
        ...process.env,
        ENABLE_ASTRO_SERVICE: "false",
      },
      logger: false,
    });

    const response = await app.inject({
      method: "POST",
      url: "/forecast/calculate",
      payload: {
        ...validPayload,
        target: "astro",
      },
    });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(astroServiceClient.calculate).not.toHaveBeenCalled();
    expect(body.astroDataSourceLabelZh).toBe("简化本地估算");
    expect(body.dataNotice).toContain("天文数据：简化本地估算");
  });

  it("calculates a deterministic glow forecast result without real network calls", async () => {
    const fetchMock = vi.fn(() => {
      throw new Error("real network calls are disabled in glow forecast tests");
    });
    vi.stubGlobal("fetch", fetchMock);
    app = buildApiServer({ authConfig: forecastTestAuthConfig, logger: false, terrainProvider:new MockTerrainProvider() });

    const response = await app.inject({
      method: "POST",
      url: "/forecast/calculate",
      payload: {
        ...validPayload,
        horizon: "7d",
        elevationMeters:1860,
        elevationSource:"manual",
        startDateTime:"2026-06-16T00:00:00+08:00",
        target: "glow",
      },
    });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(body.target).toBe("glow");
    expect(body.glowAnalysis).toMatchObject({
      sunriseGlowScore: expect.any(Number),
      sunsetGlowScore: expect.any(Number),
      lowCloudObstructionRisk: expect.any(Number),
      glowTravelScore: expect.any(Number),
      recommendationLabel: expect.stringMatching(/推荐重点关注|值得等待|谨慎参考|不建议专程/),
      dataMode: "mock",
    });
    expect(body.glowAnalysis.bestGlowWindows.length).toBeGreaterThan(1);
    expect(body.glowAnalysis.dailyGlow.length).toBeGreaterThanOrEqual(7);
    expect(body.dataNotice).toContain("天气数据：演示数据");
    expect(body.dataNotice).toContain("地形数据：演示数据");
    expect(body.dataNotice).toContain("天文数据：本地算法计算");
  });

  it("rejects unsupported horizon and target for calculation", async () => {
    app = buildApiServer({ authConfig: forecastTestAuthConfig, logger: false });

    const horizonResponse = await app.inject({
      method: "POST",
      url: "/forecast/calculate",
      payload: {
        ...validPayload,
        horizon: "96h",
      },
    });
    const targetResponse = await app.inject({
      method: "POST",
      url: "/forecast/calculate",
      payload: {
        ...validPayload,
        target: "rainbow",
      },
    });

    expect(horizonResponse.statusCode).toBe(400);
    expect(horizonResponse.json()).toMatchObject({
      error: "validation_error",
      issues: expect.arrayContaining([expect.objectContaining({ path: "horizon" })]),
    });
    expect(targetResponse.statusCode).toBe(400);
    expect(targetResponse.json()).toMatchObject({
      error: "validation_error",
      issues: expect.arrayContaining([expect.objectContaining({ path: "target" })]),
    });
  });
});
