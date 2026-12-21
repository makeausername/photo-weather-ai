import type { Direction } from "./map-geometry";

export type FinderSettings = {
  instant?: number;
  mm?: number;
  grid?: boolean;
  center?: Direction;
  target?: "sun" | "moon";
};
export type MapMoment = FinderSettings & { hour?: string };

export function momentKey(lat: number, lon: number, date: string, zone: string) {
  return [lat, lon, date, zone].join("/");
}

// A tab-local working set. Never persist positions or composition history to disk.
export function rememberMoment(
  previous: ReadonlyMap<string, MapMoment>,
  key: string,
  patch: MapMoment,
) {
  const next = new Map(previous),
    current = next.get(key);
  next.delete(key);
  next.set(key, { ...current, ...patch });
  if (next.size > 96) next.delete(next.keys().next().value!);
  return next;
}
export function selectWeatherHour(hour: string): MapMoment {
  return { hour, instant: undefined };
}
