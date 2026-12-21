import { gcj02ToWgs84 } from "@photo-weather/geo";
import type { SelectedLocation } from "./selected-location";

import { viewpointRegions, viewpointScenes } from "@photo-weather/shared";
export const provinces = viewpointRegions;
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
export const scenes = viewpointScenes;
export type PhotoScene = keyof typeof scenes;
export function inferScene(name: string): PhotoScene {
  // Specific subjects take precedence over isolated characters such as 崖 or 山.
  if (/洪崖洞|城市夜景|夜景观景|夜景机位|灯光秀|霓虹|陆家嘴|维多利亚港/.test(name)) return "night";
  if (/梯田/.test(name)) return "terrace";
  if (
    /雪山|冰川|冰峰|雪峰|珠穆朗玛|珠峰|日照金山|贡嘎|梅里十三峰/.test(name) &&
    !/天池|冰川湖|雪山湖/.test(name)
  )
    return "snow";
  if (/古建筑|古城墙|古寺|古塔|古镇|古城|故宫|天坛|祈年殿|长城|万春亭|寺庙|古村落/.test(name))
    return "heritage";
  if (
    /海岸|海角|海滨|海边|沙滩|海滩|海湾|渔港|海岛|灯塔|椰梦长廊|日光岩|岬角|海堤|滩涂|岛$|沙咀/.test(
      name,
    )
  )
    return "coast";
  if (/果子沟|峡谷|山谷|草原|草甸|河谷|大峡|山涧|天坑|峡口/.test(name)) return "valley";
  if (/湖|江畔|江边|河畔|河岸|水库|天池|湿地|河湾|江湾|河滩|瀑布|泸沽|盐池|淖尔|措$/.test(name))
    return "lake";
  if (
    /广场|公园|城墙|大桥|故宫|古镇|街道|街区|外滩|布达拉宫|建筑|老街|城区|天际线|鼓楼|钟楼|中心大厦|万春亭/.test(
      name,
    )
  )
    return "city";
  if (/峡|盆地|牧场|沙漠/.test(name)) return "valley";
  if (/山|峰|岭|垭口|金顶|光明顶|云海|山脊|崖|日观|顶$|高地/.test(name)) return "mountain";
  return "general";
}
export function sceneOf(point: SelectedLocation): PhotoScene {
  return point.scene && Object.hasOwn(scenes, point.scene) ? point.scene : inferScene(point.name);
}
// Infer only strong relief signals. Elevation alone cannot identify water or city blocks.
export function terrainScene(point: SelectedLocation, data?: TerrainEvidence | null): PhotoScene {
  const base = sceneOf(point);
  if (!data || point.sceneLocked || point.dataStatus === "verified") return base;
  const span = data.high - data.low;
  if (
    (base === "city" || base === "general") &&
    /大桥|高架桥|栈桥/.test(point.name) &&
    span >= 450 &&
    data.nearRelief >= 20
  )
    return "valley";
  if (base !== "general" || span < 400) return base;
  const fraction = (data.elevation - data.low) / span;
  if (fraction >= 0.77 && data.nearRelief >= 24) return "mountain";
  if (fraction <= 0.2 && data.nearRelief >= 15) return "valley";
  return base;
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
  if (scene === "night") warnings.push("核对楼层、亮灯时间和江面倒影方向，地形不含近处建筑遮挡。");
  if (scene === "heritage")
    warnings.push("核对建筑朝向、院墙遮挡及开放时间，地形无法区分屋顶与平台。");
  if (scene === "terrace")
    warnings.push("核对田埂高差、灌水季节和反光方向，注意选择实际观景平台。");
  if (scene === "snow") warnings.push("区分拍摄点和远处雪峰，核对雪线、峰顶云层及日照方向。");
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
