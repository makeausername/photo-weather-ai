import { gcj02ToWgs84 } from "@photo-weather/geo";
import type { SelectedLocation } from "./selected-location";

import { viewpointRegions, viewpointScenes, type PointRegion } from "@photo-weather/shared";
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
  const displayName = name.trim() || coordinateName(latitude, longitude);
  return {
    id: "manual:" + latitude.toFixed(6) + "," + longitude.toFixed(6),
    name: displayName,
    ...(name.trim() ? { customName: true } : {}),
    displayName,
    source: "manual",
    originalSource: "manual",
    latitudeWgs84: latitude,
    longitudeWgs84: longitude,
    dataStatus: "pending",
    coordinateSource: system === "WGS84" ? "手动输入 · WGS84" : system + " · 近似 WGS84",
  };
}
export function coordinateName(lat: number, lon: number) {
  return "机位 " + lat.toFixed(5) + "," + lon.toFixed(5);
}
export function unnamedStation(point: SelectedLocation) {
  return (
    !point.customName &&
    point.source === "manual" &&
    point.dataStatus !== "verified" &&
    /^(坐标位置|地图选点 -?[\d.]+,\s*-?[\d.]+|机位 -?[\d.]+,\s*-?[\d.]+)$/.test(point.name)
  );
}
export function nearbyTitle(address?: string) {
  const label = address
    ?.replace(/\s+/g, " ")
    .trim()
    .replace(/^(中华人民共和国|中国)/, "")
    .replace(/附近$/, "")
    .trim();
  return label && !/^(未知|无|暂无|未找到|undefined|null)$/.test(label)
    ? label.slice(0, 48) + "附近"
    : undefined;
}
// Preserve the landmark or street. Distance and direction are relative
// offsets, not parts of a station name. Keep the original as secondary text.
export function shortNearbyTitle(address?: string) {
  const raw = address?.replace(/附近$/, "").trim();
  if (!raw) return;
  const base = raw.replace(/(?:[东西南北]{1,2}(?:侧|方向)?)?约?\d+(?:\.\d+)?(?:公里|千米|米)$/, "");
  let name = base;
  for (const prefix of [
    /^.+?(?:省|自治区|特别行政区)/,
    /^.+?(?:自治州|地区|盟)/,
    /^.+?市/,
    /^.+?(?:自治县|县|旗|区)/,
    /^.+?(?:街道|镇|乡)/,
    /^.+?(?:游览区|风景区|景区)/,
  ]) {
    const rest = name.replace(prefix, "").trim();
    if (rest.length >= 2 && !/^\d+号?$/.test(rest)) name = rest;
  }
  return name && !/^[\d.号\s]+$/.test(name) ? name + "附近" : undefined;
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
  pointRegion?: PointRegion;
  dataset: string;
  seaLevelPatch?: boolean;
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
// The terrain describes the observer, never the subject or the address.
export function stationLandform(data?: TerrainEvidence | null) {
  if (!data) return "地形待确认";
  const { low, high, elevation, nearRelief } = data;
  if (![low, high, elevation, nearRelief].every(Number.isFinite) || high < low || nearRelief < 0)
    return "地形待确认";
  const span = high - low;
  if (data.seaLevelPatch && Math.abs(elevation) <= 30 && Math.abs(low) <= 5) return "近海低地";
  if (span <= 120) return "平缓地形";
  if (span < 400) return "起伏地形";
  const position = (elevation - low) / span;
  if (position >= 0.77 && nearRelief >= 24) return "山地高处";
  if (position <= 0.2) return nearRelief >= 15 ? "山谷低处" : "谷底平地";
  return "山地坡面";
}

// Suggest a subject when no explicit or named subject is available.
export function terrainScene(point: SelectedLocation, data?: TerrainEvidence | null): PhotoScene {
  const base = sceneOf(point);
  if (!data || point.sceneLocked || point.dataStatus === "verified") return base;
  if (
    (base === "city" || base === "general") &&
    /大桥|高架桥|栈桥/.test(point.name) &&
    data.high - data.low >= 450 &&
    data.nearRelief >= 20
  )
    return "valley";
  if (base !== "general") return base;
  switch (stationLandform(data)) {
    case "近海低地":
      return "coast";
    case "山地高处":
      return "mountain";
    case "山谷低处":
      return "valley";
    default:
      return base;
  }
}
export function sceneContext(point: SelectedLocation, data?: TerrainEvidence, nearby?: string) {
  const base = sceneOf(point);
  // Strip administrative prefixes before using a nearby address as a scene hint:
  // 山西省 or 山东省 alone says nothing about being on a summit.
  const subjectName = nearby?.replace(/附近$/, "").replace(/^.*[省市区县旗]/, "");
  const hint = subjectName && unnamedStation(point) ? inferScene(subjectName) : "general";
  const scene = terrainScene(
    !point.sceneLocked &&
      point.dataStatus !== "verified" &&
      base === "general" &&
      hint !== "general"
      ? { ...point, scene: hint }
      : point,
    data,
  );
  const landform = stationLandform(data);
  const label = scenes[scene];
  const valley = ["山地高处", "山地坡面", "山谷低处"].includes(landform);
  // The section plots the DEM low point. A lake subject does not imply the
  // sampled atmosphere is over that lake.
  const area = valley ? "谷地" : landform === "近海低地" ? "岸线周边" : "周边";
  const tips: Partial<Record<PhotoScene, string>> = {
    coast: "核对海平线、海雾与潮位。低云不能直接判定海雾。",
    lake: "核对水岸位置、倒影风速和水面能见度。",
    city: "留意能见度与楼宇遮挡，地形无法确认楼层视野。",
    night: "留意亮灯时段与城市光污染，核对楼顶和楼宇遮挡。",
    heritage: "核对建筑朝向、院墙和开放时段。",
    snow: "区分机位和雪峰高度，核对峰顶云量与日照方向。",
    terrace: "核对田埂和灌水状态，留意反光方向。",
    valley: "注意周边山体对晨昏光线的遮挡。",
    mountain: "比较机位与估算云顶高度，核对山脊遮挡。",
  };
  return {
    scene,
    label,
    landform,
    area,
    valley,
    tip:
      landform === "山地高处" && scene === "lake"
        ? "山上拍水面，分别核对山脊风和湖面雾。机位风速不代表水面风速。"
        : tips[scene] ??
          (landform === "平缓地形"
            ? "留意近地雾、能见度和地平线遮挡。"
            : "按周边低点估算云层，拍摄场景可手动指定。"),
  };
}
export function terrainAdvice(data: TerrainEvidence, scene: PhotoScene = "mountain") {
  const { low, high, elevation, nearRelief, rays } = data;
  const warnings: string[] = [];
  if (scene === "coast")
    warnings.push(
      elevation > 120
        ? "此处高于常见岸线，若在海滩拍摄，请核对海岸落点。"
        : "请核对岸线和潮位，地形采样不代表实时水位。",
    );
  if (scene === "lake")
    warnings.push(
      stationLandform(data) === "山地高处"
        ? "机位位于高处。请单独核对湖面风雾和俯拍视线。"
        : nearRelief <= 3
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
