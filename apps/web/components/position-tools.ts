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
export function distanceMeters(from: Coordinates, to: Coordinates) {
  const k = Math.PI / 180,
    dLat = (from.latitudeWgs84 - to.latitudeWgs84) * k,
    dLon = (from.longitudeWgs84 - to.longitudeWgs84) * k;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(from.latitudeWgs84 * k) * Math.cos(to.latitudeWgs84 * k) * Math.sin(dLon / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(Math.min(1, a)));
}
export function distanceLabel(from: Coordinates, to: Coordinates) {
  const meters = distanceMeters(from, to);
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
export const scenes = {
  general: "综合",
  mountain: "山峰",
  lake: "湖泊河流",
  coast: "海岸",
  city: "城市",
  valley: "峡谷草原",
} as const;
export type PhotoScene = keyof typeof scenes;
export function inferScene(name: string): PhotoScene {
  if (
    /海岸|海角|海滨|海边|沙滩|海滩|海湾|渔港|海岛|灯塔|椰梦长廊|日光岩|岬角|海堤|滩涂|岛$|沙咀/.test(
      name,
    )
  )
    return "coast";
  if (/湖|江畔|江边|河畔|河岸|水库|天池|湿地|河湾|江湾|河滩|瀑布|泸沽|盐池|淖尔|措$/.test(name))
    return "lake";
  if (
    /广场|公园|城墙|大桥|故宫|古镇|街道|街区|外滩|建筑|老街|城区|天际线|鼓楼|钟楼|中心大厦|万春亭/.test(
      name,
    )
  )
    return "city";
  if (/峡谷|山谷|草原|草甸|峡|盆地|牧场|梯田|河谷|沙漠/.test(name)) return "valley";
  if (/山|峰|岭|垭口|金顶|光明顶|云海|山脊|崖|日观|顶$|高地/.test(name)) return "mountain";
  return "general";
}
export function sceneOf(point: SelectedLocation): PhotoScene {
  return point.scene && Object.hasOwn(scenes, point.scene) ? point.scene : inferScene(point.name);
}
export function terrainAdvice(
  { low, high, elevation, nearRelief, rays }: TerrainEvidence,
  scene: PhotoScene = "mountain",
) {
  const warnings: string[] = [];
  if (scene === "coast")
    warnings.push(
      elevation > 120
        ? "此处高于常见岸线，若在海滩拍摄，请核对海岸落点。"
        : "请核对岸线和潮位，地形采样不代表实时水位。",
    );
  if (scene === "lake")
    warnings.push(
      nearRelief <= 3
        ? "附近地形平坦，落点可能在水面，请核对岸边拍摄位置。"
        : "请核对水岸和拍摄方向，留意水位变化。",
    );
  if (scene === "city") warnings.push("地形采样无法确认拍摄楼层、楼顶高度及近处建筑遮挡。");
  if (scene === "valley" && high - low >= 250)
    warnings.push("周边落差较大，山体可能推迟见光或提前遮住夕阳。");
  if (scene === "mountain" && high - elevation >= 250 && elevation - low <= (high - low) * 0.25)
    warnings.push("此处接近周边低处，若要拍山顶，请核对是否选到了入口或山脚。");
  if (nearRelief >= 100)
    warnings.push("百米内地势陡峭，少量定位偏差就会影响海拔，请放大地图核对。");
  if (rays < 360) warnings.push("部分方向缺少遮挡数据。");
  return warnings.join("");
}
