import { z } from "zod";

export const mapProviderNames = {
  amap: "高德地图",
  tianditu: "天地图",
  open_meteo: "Open-Meteo",
  off: "关闭",
} as const;
export const mapMetricNames = {
  amapMap: "高德 · 地图初始化",
  amapSearch: "高德 · 地点搜索",
  amapReverse: "高德 · 逆地理编码",
  tdtTiles: "天地图 · 底图与注记瓦片",
  tdtSearch: "天地图 · 地点搜索",
  tdtReverse: "天地图 · 逆地理编码",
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
  search: z.enum(["open_meteo", "amap", "tianditu", "off"]),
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
      openSearch: quota,
    })
    .strict(),
});
export type MapSettings = z.infer<typeof mapServiceSchema>;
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
    alert: "over" | "warning" | "ok";
  }[];
};
export const mapDefaults: MapSettings = {
  revision: 0,
  basemap: "amap",
  search: "open_meteo",
  warning: 80,
  attribution: "",
  quotas: {
    amapMap: { period: "month", limit: 1500000 },
    amapSearch: { period: "month", limit: 5000 },
    amapReverse: { period: "month", limit: 150000 },
    tdtTiles: { period: "day", limit: 0 },
    tdtSearch: { period: "day", limit: 0 },
    tdtReverse: { period: "day", limit: 0 },
    openSearch: { period: "day", limit: 0 },
  },
};
