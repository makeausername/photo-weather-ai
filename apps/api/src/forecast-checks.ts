import { createHmac } from "node:crypto";
import { getPrismaClient } from "@photo-weather/db";
import type {
  Coordinates,
  ProfessionalHourlyDataPoint,
  PointRegion,
  VerificationReport,
  VerificationRow,
} from "@photo-weather/shared";
import type { WeatherDataBundle, WeatherRequestInput } from "@photo-weather/weather";
import type { FastifyInstance } from "fastify";
import { resolveRegion } from "./point-region.js";

const hour = 3600000;
const tolerance = 10 * 60000;
function rainSignal(value: number | null | undefined) {
  return value == null || !Number.isFinite(value) || value < 0 ? null : value >= 0.1;
}

export function verificationBatch(
  bundle: WeatherDataBundle,
  coordinates: Coordinates,
  now: number,
  displayed?: readonly ProfessionalHourlyDataPoint[],
) {
  if (bundle.dataMode !== "real") return;
  const current = bundle.current;
  const stamp = Date.parse(current?.observedAt ?? "");
  const target = Math.round(stamp / hour) * hour;
  const observation =
    current?.provider === "qweather" &&
    current.dataKind === "observation" &&
    current.coordinates.latitude === coordinates.latitude &&
    current.coordinates.longitude === coordinates.longitude &&
    /(?:Z|[+-]\d\d:\d\d)$/.test(current.observedAt) &&
    stamp <= now &&
    now - stamp <= hour &&
    Math.abs(target - stamp) <= tolerance &&
    Number.isFinite(current.temperatureCelsius) &&
    current.windSpeedMetersPerSecond >= 0 &&
    Number.isFinite(current.windSpeedMetersPerSecond) &&
    current.cloudCoverPercent >= 0 &&
    current.cloudCoverPercent <= 100
      ? {
          valid: new Date(target),
          observed: new Date(stamp),
          actualTemp: current.temperatureCelsius,
          actualWind: current.windSpeedMetersPerSecond,
          actualCloud: current.cloudCoverPercent,
          actualRain: rainSignal(current.precipitationAmountMm),
        }
      : undefined;
  // For interactive forecasts verify the values actually shown after terrain adjustment.
  const visible = displayed && new Map(displayed.map((row) => [Date.parse(row.time), row]));
  const rows = bundle.hourly.flatMap((h) => {
    const time = Date.parse(h.time);
    const leadHours = (time - now) / hour;
    const shown = visible?.get(time);
    if (
      visible &&
      (!shown ||
        shown.displayedTemperatureC == null ||
        shown.windSpeedMs == null ||
        shown.cloudTotalPercent == null)
    )
      return [];
    if (
      !Number.isFinite(time) ||
      time % hour !== 0 ||
      leadHours < 1 ||
      leadHours > 72 ||
      (h.dataMode && h.dataMode !== "real") ||
      !Number.isFinite(h.temperature) ||
      !(h.windSpeed >= 0 && Number.isFinite(h.windSpeed)) ||
      !(h.cloudTotal >= 0 && h.cloudTotal <= 100) ||
      ["temperature", "windSpeed", "cloudTotal"].some((field) => h.missingFields?.includes(field))
    )
      return [];
    return [
      {
        valid: new Date(time),
        issued: new Date(now),
        lead: leadHours <= 6 ? "1–6 小时" : leadHours <= 24 ? "6–24 小时" : "24–72 小时",
        temp: shown?.displayedTemperatureC ?? h.temperature,
        wind: shown?.windSpeedMs ?? h.windSpeed,
        cloud: shown?.cloudTotalPercent ?? h.cloudTotal,
        rain: h.missingFields?.some((f) => f === "precipitationAmountMm" || f === "precipitation")
          ? null
          : rainSignal(shown ? shown.precipitationAmountMm : h.precipitationAmountMm),
      },
    ];
  });
  return { observation, rows };
}

export async function recordChecks(
  bundle: WeatherDataBundle,
  coordinates: Coordinates,
  region: PointRegion,
  elevation: number | null | undefined,
  source = "日常查询",
  displayed?: readonly ProfessionalHourlyDataPoint[],
) {
  const key = process.env.JWT_SECRET;
  const batch = verificationBatch(bundle, coordinates, Date.now(), displayed);
  if (!key || !batch) return;
  // No user, location name or reversible coordinate is recorded. A key rotation starts new pairs.
  const point = createHmac("sha256", key)
    .update(
      "weather-check/v1:" +
        coordinates.latitude.toFixed(6) +
        "," +
        coordinates.longitude.toFixed(6),
    )
    .digest("hex");
  const db = await getPrismaClient();
  const obs = batch.observation;
  if (obs) {
    // The closest timestamp wins, including when the provider replays a cached observation.
    await db.$executeRaw`UPDATE "forecast_checks" SET observed=${obs.observed},
      "actualTemp"=${obs.actualTemp},"actualWind"=${obs.actualWind},"actualCloud"=${obs.actualCloud},"actualRain"=${obs.actualRain}
      WHERE point=${point} AND valid=${obs.valid} AND issued < ${obs.observed} AND
      (observed IS NULL OR abs(extract(epoch from observed-valid)) > ${Math.abs(obs.observed.getTime() - obs.valid.getTime()) / 1000})`;
  }
  const providers = [
    ...new Set(
      bundle.sourceSummaries?.filter((s) => s.status === "available").map((s) => s.providerCode),
    ),
  ].sort();
  const model = providers.join(" + ") || bundle.providerCode;
  const height =
    elevation == null
      ? "海拔未知"
      : elevation < 500
        ? "低于 500 m"
        : elevation < 2000
          ? "500–1999 m"
          : "2000 m 及以上";
  if (batch.rows.length)
    await db.forecastCheck.createMany({
      data: batch.rows.map((row) => ({
        ...row,
        point,
        source,
        province: region.province || "区划待核对",
        height,
        model,
      })),
      skipDuplicates: true,
    });
}

const stations = [
  [31.23962, 121.496037],
  [44.494193, 81.133178],
  [29.57199, 106.571382],
  [33.720844, 111.643645],
  [29.65, 91.13],
  [45.75, 126.64],
  [20.02, 110.33],
  [39.91, 116.39],
];
export function stationCount(env: NodeJS.ProcessEnv) {
  return /^[1-8]$/.test(env.WEATHER_VERIFY_STATIONS ?? "")
    ? Number(env.WEATHER_VERIFY_STATIONS)
    : 0;
}

export function startVerification(
  app: FastifyInstance,
  env: NodeJS.ProcessEnv,
  weather: { getWeatherDataBundle(input: WeatherRequestInput): Promise<WeatherDataBundle> },
) {
  const count = stationCount(env);
  let lastSlot = -1,
    lastCleanup = -1,
    running = false;
  async function tick() {
    if (running) return;
    const now = Date.now(),
      slot = Math.floor(now / (6 * hour)),
      day = Math.floor(now / (24 * hour));
    running = true;
    try {
      if (lastCleanup !== day) {
        const db = await getPrismaClient();
        await db.forecastCheck.deleteMany({
          where: { valid: { lt: new Date(now - 90 * 24 * hour) } },
        });
        lastCleanup = day;
      }
      // Every six hours, shortly after the hour to catch the latest observation.
      if (
        !count ||
        slot === lastSlot ||
        now % (6 * hour) < 8 * 60000 ||
        now % (6 * hour) >= 14 * 60000
      )
        return;
      lastSlot = slot;
      for (const [latitude, longitude] of stations.slice(0, count)) {
        try {
          const coordinates = {
            latitude: latitude!,
            longitude: longitude!,
            system: "wgs84" as const,
          };
          const bundle = await weather.getWeatherDataBundle({
            coordinates,
            horizon: "72h",
            hours: 72,
            days: 4,
            target: "general",
            timezone: "Asia/Shanghai",
          });
          await recordChecks(
            bundle,
            coordinates,
            resolveRegion(coordinates),
            undefined,
            "固定样点",
          );
        } catch {
          app.log.warn("定时预报样点采集失败");
        }
      }
    } catch {
      app.log.warn("预报验证维护失败");
    } finally {
      running = false;
    }
  }
  const timer = setInterval(() => void tick(), 60000);
  timer.unref();
  app.addHook("onClose", async () => {
    clearInterval(timer);
  });
}

export const dimensions = ["lead", "province", "height", "model", "season", "source"] as const;
export async function verificationReport(
  dimension: (typeof dimensions)[number],
  env: NodeJS.ProcessEnv,
): Promise<VerificationReport> {
  const db = await getPrismaClient();
  const rows = await db.$queryRaw<VerificationRow[]>`
    WITH grouped AS (
      SELECT *, CASE ${dimension}::text WHEN 'province' THEN province WHEN 'height' THEN height
        WHEN 'model' THEN model WHEN 'source' THEN source WHEN 'season' THEN
          (ARRAY['冬季','春季','夏季','秋季'])[1+(extract(month from valid at time zone 'Asia/Shanghai')::int % 12)/3]
        ELSE lead END AS label
      FROM forecast_checks WHERE valid >= now()-interval '90 days'
    )
    SELECT label AS "groupName", count(*)::int total, count(observed)::int matched,
      (count(*) FILTER(WHERE observed IS NULL AND valid > now()-interval '70 minutes'))::int pending,
      avg(abs(temp-"actualTemp"))::float8 temp, avg(abs(wind-"actualWind"))::float8 wind,
      avg(abs(cloud-"actualCloud"))::float8 cloud,
      (count(*) FILTER(WHERE rain AND "actualRain"))::int hits,
      (count(*) FILTER(WHERE NOT rain AND "actualRain"))::int misses,
      (count(*) FILTER(WHERE rain AND NOT "actualRain"))::int "falseAlarms",
      (count(*) FILTER(WHERE NOT rain AND NOT "actualRain"))::int dry,
      max(observed) latest FROM grouped GROUP BY label ORDER BY matched DESC,label`;
  return { stations: stationCount(env), rows };
}
