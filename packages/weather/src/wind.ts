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
  let rejected = false;
  const valid = pool.flatMap(({ hour, bundle }) => {
    const windSpeed = read(hour, "windSpeed", 150);
    if (windSpeed == null) {
      rejected = true;
      return [];
    }
    const windDirection = read(hour, "windDirection", 360);
    const gust = read(hour, "windGust", 180);
    const windGust = gust != null && gust >= windSpeed ? gust : null;
    if (
      (hour.windGust != null && windGust == null) ||
      (hour.windDirection != null && windDirection == null) ||
      hour.windConflict
    )
      rejected = true;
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
  const conflict =
    rejected ||
    valid.some((v) => {
      if (Math.abs(v.windSpeed - best.windSpeed) >= 4) return true;
      if (v.windGust != null && best.windGust != null && Math.abs(v.windGust - best.windGust) >= 6)
        return true;
      if (
        v.windDirection == null ||
        best.windDirection == null ||
        Math.min(v.windSpeed, best.windSpeed) < 2
      )
        return false;
      const delta = Math.abs(v.windDirection - best.windDirection);
      return Math.min(delta, 360 - delta) >= 90;
    });
  return { best, conflict };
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
  next.windConflict = conflict;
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
      providerCode: source?.providerCode ?? bundle.providerCode,
      providerLabelZh: source?.providerLabelZh ?? bundle.providerLabelZh,
      sourceId: source?.sourceId ?? summary?.providerId,
      modelName: source?.modelName ?? summary?.modelName,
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
