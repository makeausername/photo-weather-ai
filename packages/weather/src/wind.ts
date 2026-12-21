import type {
  NormalizedHourlyWeather,
  NormalizedWeatherFieldMetadataMap,
} from "@photo-weather/shared";
import type { WeatherDataBundle } from "./types.js";

export const windFields = ["windSpeed", "windDirection", "windGust"] as const;
type Field = (typeof windFields)[number];
type Candidate = { hour: NormalizedHourlyWeather; bundle: WeatherDataBundle };

function read(hour: NormalizedHourlyWeather, field: Field, max: number) {
  const value = hour[field],
    meta = hour.fieldMetadata?.[field];
  if (
    value == null ||
    !Number.isFinite(value) ||
    value < 0 ||
    value > max ||
    hour.missingFields?.some((m) => m === field || m === "invalid:" + field) ||
    meta?.validationStatus === "rejected_outlier" ||
    meta?.validationStatus === "unit_uncertain"
  )
    return null;
  const speed = hour.fieldMetadata?.windSpeed;
  const start = Date.parse(hour.time);
  // Open-Meteo stamps a preceding-hour maximum at the interval END.
  // Only accept that timestamp when the normalizer verified this exact hour.
  if (field === "windGust" && (meta?.intervalStart || meta?.intervalEnd)) {
    if (
      Date.parse(meta.intervalStart ?? "") !== start ||
      Date.parse(meta.intervalEnd ?? "") !== start + 3600000
    )
      return null;
    if (meta.sourceValidTime && Date.parse(meta.sourceValidTime) !== start + 3600000) return null;
  } else if (meta?.sourceValidTime && Date.parse(meta.sourceValidTime) !== start) return null;
  for (const key of ["providerCode", "sourceId", "modelName"] as const) {
    if (meta?.[key] && speed?.[key] && meta[key] !== speed[key]) return null;
  }
  return value;
}

// Always choose a physical wind report, never independently synthesize the three components.
export function chooseWind(
  candidates: readonly Candidate[],
  primary: NormalizedHourlyWeather,
  reference: number,
) {
  const pool = candidates.some((c) => c.bundle.dataMode === "real")
    ? candidates.filter((c) => c.bundle.dataMode === "real")
    : candidates;
  const reasons = new Set<string>();
  const valid = pool.flatMap(({ hour, bundle }) => {
    // Retain internal model disagreements in the second, cross-provider pass.
    for (const reason of hour.windConflictReasons ?? []) reasons.add(reason);
    if (hour.windConflict && !hour.windConflictReasons?.length) reasons.add("来源内部有分歧");
    const windSpeed = read(hour, "windSpeed", 150);
    if (windSpeed == null) {
      reasons.add("已排除无效风速");
      return [];
    }
    const windDirection = read(hour, "windDirection", 360);
    const gust = read(hour, "windGust", 180);
    const windGust = gust != null && gust >= windSpeed ? gust : null;
    if (hour.windGust != null && windGust == null)
      reasons.add(gust != null ? "已剔除低于风速的阵风" : "已剔除无效阵风");
    if (hour.windDirection != null && windDirection == null) reasons.add("已剔除无效风向");
    const quality = (windDirection != null || windSpeed === 0 ? 2 : 0) + (windGust != null ? 1 : 0);
    return [{ hour, bundle, windSpeed, windDirection, windGust, quality }];
  });
  valid.sort(
    (a, b) =>
      b.quality - a.quality ||
      Math.abs(a.windSpeed - reference) - Math.abs(b.windSpeed - reference) ||
      Number(b.hour === primary) - Number(a.hour === primary),
  );
  const best = valid[0];
  if (!best) return null;
  // Compare all pairs: a middle-of-the-range winner can hide disagreement
  // between two other models. Direction differences wrap through north.
  for (const [i, a] of valid.entries()) {
    for (const b of valid.slice(i + 1)) {
      if (Math.abs(a.windSpeed - b.windSpeed) >= 4) reasons.add("风速相差至少 4 m/s");
      if (a.windGust != null && b.windGust != null && Math.abs(a.windGust - b.windGust) >= 6)
        reasons.add("阵风相差至少 6 m/s");
      if (
        a.windDirection == null ||
        b.windDirection == null ||
        Math.min(a.windSpeed, b.windSpeed) < 2
      )
        continue;
      const delta = Math.abs(a.windDirection - b.windDirection);
      if (Math.min(delta, 360 - delta) >= 90) reasons.add("风向相差至少 90°");
    }
  }
  return { best, conflict: reasons.size > 0, reasons: [...reasons] };
}

const modelLabels: Record<string, string> = {
  best_match: "自动匹配",
  icon_global: "ICON Global",
  gfs_global: "GFS Global",
  gfs_seamless: "GFS Seamless",
  cma_grapes_global: "CMA GRAPES Global",
  ecmwf_ifs025: "ECMWF IFS 0.25°",
};
function windSource(provider: string, model?: string) {
  if (provider === "open_meteo") {
    const name = model && Object.hasOwn(modelLabels, model) ? modelLabels[model] : undefined;
    return name ? "Open-Meteo · " + name : "Open-Meteo";
  }
  if (provider === "qweather") return "和风天气";
  if (provider === "meteoblue") return "meteoblue";
  return undefined;
}

export function applyWind(
  selection: NonNullable<ReturnType<typeof chooseWind>>,
  next: Record<string, unknown>,
  metadata: NormalizedWeatherFieldMetadataMap,
  missing: Set<string>,
  estimated: Set<string>,
) {
  const { best, conflict } = selection;
  const { hour, bundle } = best;
  const source = hour.fieldMetadata?.windSpeed;
  const summary = bundle.sourceSummaries?.[0];
  const provider = source?.providerCode ?? bundle.providerCode;
  const model = source?.modelName ?? summary?.modelName;
  next.windSource = windSource(provider, model);
  next.windConflict = conflict;
  next.windConflictReasons = conflict ? selection.reasons : undefined;
  for (const field of windFields) {
    const own = hour.fieldMetadata?.[field],
      stats = metadata[field];
    const value = best[field];
    const inferred = own?.estimated ?? hour.estimatedFields?.includes(field) ?? false;
    next[field] = value;
    missing.delete("invalid:" + field);
    if (value == null) missing.add(field);
    else missing.delete(field);
    if (value != null && inferred) estimated.add(field);
    else estimated.delete(field);
    metadata[field] = {
      ...own,
      value,
      providerCode: provider,
      providerLabelZh: source?.providerLabelZh ?? bundle.providerLabelZh,
      sourceId: source?.sourceId ?? summary?.providerId,
      modelName: model,
      sourceValidTime: own?.sourceValidTime ?? hour.time,
      estimated: inferred,
      missingReason: value == null ? "no_consistent_wind_value" : undefined,
      consensusStrategy: "same_source_wind",
      modelCount: stats?.modelCount,
      providerCount: stats?.providerCount,
      minValue: stats?.minValue,
      maxValue: stats?.maxValue,
      medianValue: stats?.medianValue,
      spread: stats?.spread,
    };
  }
}
