import { z } from "zod";

export const mapProviderNames = {
  amap: "高德地图",
  tianditu: "天地图",
  tdt_browser: "天地图浏览器端",
  follow: "跟随搜索",
  open_meteo: "Open-Meteo",
  off: "关闭",
} as const;
export const mapMetricNames = {
  amapMap: "高德 · 地图初始化",
  amapSearch: "高德 · 地点搜索",
  amapReverse: "高德 · 逆地理编码",
  tdtTiles: "天地图 · 底图与注记瓦片",
  tdtSearch: "天地图服务端 · 地点搜索",
  tdtReverse: "天地图服务端 · 逆地理编码",
  browserSearch: "天地图浏览器端 · 地点搜索",
  browserReverse: "天地图浏览器端 · 逆地理编码",
  openSearch: "Open-Meteo · 地点搜索",
} as const;
export type MapMetric = keyof typeof mapMetricNames;
export const mapMetrics = Object.keys(mapMetricNames) as MapMetric[];
const quota = z
  .object({ period: z.enum(["month", "day"]), limit: z.number().int().min(0).max(2000000000) })
  .strict();
export const mapServiceSchema = z.object({
  revision: z.number().int().min(0).max(2147483646),
  basemap: z.enum(["amap", "tianditu", "off"]),
  search: z.enum(["open_meteo", "amap", "tianditu", "tdt_browser", "off"]),
  reverse: z.enum(["follow", "amap", "tianditu", "tdt_browser", "off"]).default("follow"),
  fallback: z.enum(["open_meteo", "amap", "off"]).default("off"),
  warning: z.number().int().min(1).max(100),
  attribution: z
    .string()
    .trim()
    .max(80)
    .regex(/^[^<>{}]*$/)
    .refine((value) => [...value].every((c) => c.charCodeAt(0) >= 32)),
  quotas: z
    .object({
      amapMap: quota,
      amapSearch: quota,
      amapReverse: quota,
      tdtTiles: quota,
      tdtSearch: quota,
      tdtReverse: quota,
      browserSearch: quota.default({ period: "day", limit: 3000 }),
      browserReverse: quota.default({ period: "day", limit: 7000 }),
      openSearch: quota,
    })
    .strict(),
});
export type MapSettings = z.infer<typeof mapServiceSchema>;
export function reverseService(settings: Pick<MapSettings, "search" | "reverse">) {
  if (settings.reverse !== "follow") return settings.reverse;
  return settings.search === "open_meteo" ? "off" : settings.search;
}
export function requiresApproval(before: MapSettings, after: MapSettings) {
  return (
    (after.basemap !== before.basemap && after.basemap !== "off") ||
    (["search", "reverse", "fallback"] as const).some(
      (field) =>
        before[field] !== after[field] &&
        ["amap", "tianditu", "tdt_browser"].includes(after[field]),
    )
  );
}
export type MapReport = {
  config: MapSettings;
  ready: { amapMap: boolean; amapSearch: boolean; browserKey: boolean; serverKey: boolean };
  today: string;
  usage: {
    metric: MapMetric;
    today: number;
    month: number;
    failures: number;
    used: number;
    alert: "over" | "critical" | "warning" | "ok";
  }[];
};
export const mapDefaults: MapSettings = {
  revision: 0,
  basemap: "amap",
  search: "open_meteo",
  reverse: "follow",
  fallback: "off",
  warning: 80,
  attribution: "",
  quotas: {
    amapMap: { period: "month", limit: 1500000 },
    amapSearch: { period: "month", limit: 5000 },
    amapReverse: { period: "month", limit: 150000 },
    tdtTiles: { period: "day", limit: 0 },
    tdtSearch: { period: "day", limit: 0 },
    tdtReverse: { period: "day", limit: 0 },
    browserSearch: { period: "day", limit: 3000 },
    browserReverse: { period: "day", limit: 7000 },
    openSearch: { period: "day", limit: 0 },
  },
};
