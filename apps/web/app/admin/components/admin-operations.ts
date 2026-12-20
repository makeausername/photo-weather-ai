import type { AdminOperations, HourSample } from "@photo-weather/shared";

export const hour = 3600000;
export const shanghai = (
  time: number,
  options: Intl.DateTimeFormatOptions = { hour: "2-digit", minute: "2-digit" },
) => new Date(time).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", ...options });
const startOfDay = (time: number) =>
  Math.floor((time + 8 * hour) / (24 * hour)) * 24 * hour - 8 * hour;
export function periods(data: AdminOperations, days: boolean) {
  const count = days ? 7 : 24;
  const width = days ? 24 * hour : hour;
  const end = days ? startOfDay(data.sampledAt) : Math.floor(data.sampledAt / width) * width;
  return Array.from({ length: count }, (_, i) => {
    const start = end - (count - 1 - i) * width;
    const requests = data.services.forecast
      .filter((r) => r.hour >= start && r.hour < start + width)
      .reduce((sum, r) => sum + r.requests, 0);
    return {
      start,
      label: shanghai(
        start,
        days ? { month: "numeric", day: "numeric" } : { hour: "2-digit", minute: "2-digit" },
      ),
      value: start + width <= data.startedAt ? null : requests,
    };
  });
}
export function totals(rows: HourSample[]) {
  const sum = (key: "requests" | "failures" | "cached" | "stale" | "totalMs") =>
    rows.reduce((s, r) => s + r[key], 0);
  const requests = sum("requests"),
    failures = sum("failures");
  return {
    requests,
    failures,
    stale: sum("stale"),
    last: rows.at(-1),
    success: requests ? (((requests - failures) * 100) / requests).toFixed(1) + "%" : "—",
    cache:
      requests > failures ? ((sum("cached") * 100) / (requests - failures)).toFixed(1) + "%" : "—",
    average: requests ? Math.round(sum("totalMs") / requests) + " ms" : "—",
  };
}
export function lastDay(data: AdminOperations) {
  const start = Math.floor(data.sampledAt / hour) * hour - 23 * hour;
  return (Object.keys(data.services) as (keyof AdminOperations["services"])[]).map((key) => {
    const rows = data.services[key].filter((r) => r.hour >= start);
    const stats = totals(rows);
    const label = {
      forecast: "预报计算",
      terrain: "地形剖面",
      places: "地点搜索",
      reverse: "坐标反查",
    }[key];
    return { key, label, rows, ...stats, attention: !!(stats.failures || stats.stale), start };
  });
}
