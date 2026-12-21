import type { ForecastWeatherAlert, PointRegion } from "./types.js";

export const scopeLabels = {
  local: "本区县发布",
  city: "所在市州发布",
  province: "省级发布",
  boundary: "交界地区发布",
  other: "周边或跨区发布",
  unknown: "范围待核对",
};

export function regionLabel(region: PointRegion) {
  const parts = [...new Set([region.province, region.city, region.district].filter(Boolean))];
  return [
    parts.join(" · "),
    region.status === "boundary"
      ? "临近区界，需核对" +
        (region.candidates?.length ? "（" + region.candidates.join(" / ") + "）" : "")
      : region.status === "partial"
        ? "区县待核对"
        : region.status === "unknown"
          ? "行政区待核对"
          : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

// The provider matched the coordinate. Issuer jurisdiction is not the warning footprint.
export function issuerScope(
  sender: string | undefined,
  region: PointRegion,
): NonNullable<ForecastWeatherAlert["scope"]> {
  const name = sender?.trim().replace(/(?:气象台|气象局|气象服务中心|预警信息发布中心)$/, "");
  if (!name || name === sender?.trim() || !region.province) return "unknown";
  const { district, city, province } = region;
  const short = province.replace(/(?:壮族|回族|维吾尔)?自治区$|省$|市$|特别行政区$/, "");
  const roots = [province, short, ""];
  if (district && roots.some((p) => [city || "", ""].some((c) => name === p + c + district)))
    return "local";
  if (city && roots.some((p) => name === p + city)) return "city";
  if (name === province || name === short) return "province";
  if (
    region.status === "boundary" &&
    region.candidates?.some((c) => name === c || name === province + c)
  )
    return "boundary";
  if (district && /(?:县|市|区|旗|州|盟|地区)$/.test(name)) return "other";
  return "unknown";
}

export function matchAlerts(
  alerts: readonly ForecastWeatherAlert[],
  region: PointRegion,
  now: number,
) {
  const unique = new Map<string, ForecastWeatherAlert>();
  const priority = { red: 4, orange: 3, yellow: 2, blue: 1, unknown: 0 };
  const proximity = { local: 5, city: 4, boundary: 3, province: 2, unknown: 1, other: 0 };
  for (const alert of alerts) {
    const start = Date.parse(alert.startsAt),
      end = alert.endsAt ? Date.parse(alert.endsAt) : Infinity;
    if (!Number.isFinite(start) || !(end > Math.max(now, start))) continue;
    const old = unique.get(alert.id);
    if (
      !old ||
      Date.parse(old.issuedAt ?? old.startsAt) < Date.parse(alert.issuedAt ?? alert.startsAt)
    )
      unique.set(alert.id, { ...alert, scope: issuerScope(alert.senderName, region) });
  }
  return [...unique.values()].sort(
    (a, b) =>
      priority[b.level] - priority[a.level] ||
      proximity[b.scope ?? "unknown"] - proximity[a.scope ?? "unknown"] ||
      Date.parse(b.issuedAt ?? b.startsAt) - Date.parse(a.issuedAt ?? a.startsAt),
  );
}
