import { createNightSky } from "@photo-weather/astro";
import type { ProfessionalHourlyDataPoint as Hour, DailyAstro } from "@photo-weather/shared";

export type Night = ReturnType<typeof createNightSky>;
export type Instant = ReturnType<Night["at"]>;
export const minute = 60000;
export { createNightSky };

export function nightBounds(night: Night) {
  const dark = night.track.filter((v) => v.sunAltitude <= 0);
  // No sunset or sunrise in a polar night. Keep the full local observing day.
  return {
    from: dark[0]?.ms ?? night.start,
    to: dark.at(-1)?.ms ?? night.end - 5 * minute,
    polarDay: !dark.length,
  };
}
export function startTime(night: Night, day?: DailyAstro, rows: readonly Hour[] = []) {
  const { from, to } = nightBounds(night);
  const suggested = day?.recommendedMilkyWayWindow;
  if (suggested) {
    const mid = (Date.parse(suggested.start) + Date.parse(suggested.end)) / 2;
    if (mid >= from && mid <= to) return mid;
  }
  const nightRows = rows.map((row) => Date.parse(row.time)).filter((ms) => ms >= from && ms <= to);
  const candidates = night.track.filter((p) => p.ms >= from && p.ms <= to && p.sunAltitude <= -12);
  const covered = candidates.filter((p) =>
    nightRows.some((ms) => Math.abs(p.ms - ms) <= 30 * minute),
  );
  const pool = covered.length ? covered : candidates;
  const peak = pool.reduce<(typeof pool)[number] | undefined>(
    (a, b) => (!a || b.altitude > a.altitude ? b : a),
    undefined,
  );
  // If the core never rises, show the winter sky, without recommending a time.
  if (peak && peak.altitude > 0) return peak.ms;
  return pool[Math.floor(pool.length / 2)]?.ms ?? (from + to) / 2;
}
export function nearestHour(rows: readonly Hour[], ms: number) {
  let nearest: Hour | undefined,
    distance = Infinity;
  for (const row of rows) {
    const d = Math.abs(Date.parse(row.time) - ms);
    if (d <= 30 * minute && d < distance) {
      nearest = row;
      distance = d;
    }
  }
  return nearest;
}
export function skyConditions(row?: Hour) {
  const percent = (v: number | null | undefined) =>
    v == null || !Number.isFinite(v) ? undefined : Math.min(100, Math.max(0, v)) / 100;
  const total = percent(row?.cloudTotalPercent);
  const low = percent(row?.cloudLowPercent),
    mid = percent(row?.cloudMidPercent),
    high = percent(row?.cloudHighPercent);
  const layered =
    row?.cloudLayerBasis === "explicit_layers" && low != null && mid != null && high != null;
  // A visual attenuation only. Total cloud cover cannot locate individual clouds.
  const cover = layered ? 1 - (1 - low) * (1 - 0.8 * mid) * (1 - 0.45 * high) : total;
  const visibility = row?.visibilityMeters;
  const mist =
    visibility == null || !Number.isFinite(visibility)
      ? undefined
      : Math.exp(-Math.max(0, visibility) / 5000);
  return { cover, mist, layered, available: cover != null || mist != null };
}
