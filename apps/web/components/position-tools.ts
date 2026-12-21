import { gcj02ToWgs84 } from "@photo-weather/geo";
import type { SelectedLocation } from "./selected-location";

export const provinces =
  "11北京 12天津 13河北 14山西 15内蒙古 21辽宁 22吉林 23黑龙江 31上海 32江苏 33浙江 34安徽 35福建 36江西 37山东 41河南 42湖北 43湖南 44广东 45广西 46海南 50重庆 51四川 52贵州 53云南 54西藏 61陕西 62甘肃 63青海 64宁夏 65新疆 71台湾 81香港 82澳门"
    .split(" ")
    .map((s) => ({ name: s.slice(2), code: "156" + s.slice(0, 2) + "0000" }));
export const systems = ["WGS84", "CGCS2000", "GCJ-02", "BD-09"] as const;
export type System = (typeof systems)[number];
export function parsePoint(
  raw: string,
  order: "lat" | "lng",
  system: System,
  name: string,
): SelectedLocation {
  const parts = raw.trim().split(/\s*[,，]\s*|\s+/);
  if (parts.length !== 2 || !parts.every((v) => /^[+-]?\d+(?:\.\d+)?$/.test(v)))
    throw Error("请输入两个十进制度数，用逗号或空格分隔。");
  const [a, b] = parts.map(Number) as [number, number];
  let [latitude, longitude] = order === "lat" ? [a, b] : [b, a];
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180)
    throw Error("纬度应在 ±90° 内，经度应在 ±180° 内。请检查经纬度顺序。");
  if (system === "BD-09") {
    const x = longitude - 0.0065,
      y = latitude - 0.006,
      k = (Math.PI * 3000) / 180;
    const r = Math.hypot(x, y) - 0.00002 * Math.sin(y * k),
      angle = Math.atan2(y, x) - 0.000003 * Math.cos(x * k);
    latitude = r * Math.sin(angle);
    longitude = r * Math.cos(angle);
  }
  if (system === "GCJ-02" || system === "BD-09") {
    if (latitude < 0 || latitude > 56 || longitude < 72 || longitude > 138)
      throw Error("坐标超出转换范围，请确认顺序或使用 WGS84。");
    ({ latitude, longitude } = gcj02ToWgs84({ latitude, longitude, system: "gcj02" }));
  }
  const displayName = name.trim() || "坐标位置";
  return {
    id: "manual:" + latitude.toFixed(6) + "," + longitude.toFixed(6),
    name: displayName,
    displayName,
    source: "manual",
    originalSource: "manual",
    latitudeWgs84: latitude,
    longitudeWgs84: longitude,
    dataStatus: "pending",
    coordinateSource: system === "WGS84" ? "手动输入 · WGS84" : system + " · 近似 WGS84",
  };
}
type Coordinates = Pick<SelectedLocation, "latitudeWgs84" | "longitudeWgs84">;
export function distanceLabel(from: Coordinates, to: Coordinates) {
  const k = Math.PI / 180,
    dLat = (from.latitudeWgs84 - to.latitudeWgs84) * k,
    dLon = (from.longitudeWgs84 - to.longitudeWgs84) * k;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(from.latitudeWgs84 * k) * Math.cos(to.latitudeWgs84 * k) * Math.sin(dLon / 2) ** 2;
  const meters = 12742000 * Math.asin(Math.sqrt(Math.min(1, a)));
  return meters < 1000 ? Math.round(meters) + " m" : (meters / 1000).toFixed(1) + " km";
}
export type TerrainEvidence = {
  dataset: string;
  elevation: number;
  low: number;
  high: number;
  nearRelief: number;
  ridgeBearing: number;
  rays: number;
};
export function terrainAdvice({ low, high, elevation, nearRelief, rays }: TerrainEvidence) {
  const warnings: string[] = [];
  if (high - elevation >= 250 && elevation - low <= (high - low) * 0.25)
    warnings.push("此处接近周边低处，若要拍山顶，请核对是否选到了入口或山脚。");
  if (nearRelief >= 100)
    warnings.push("百米内地势陡峭，少量定位偏差就会影响海拔，请放大地图核对。");
  if (rays < 360) warnings.push("部分方向缺少遮挡数据。");
  return warnings.join("");
}
