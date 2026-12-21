import type { PublicViewpoints, Viewpoint } from "@photo-weather/shared";
import { publicApiFetch } from "./api-client";
import { distanceMeters, inferScene, provinces, type PhotoScene } from "./position-tools";
import type { SelectedLocation } from "./selected-location";

export const datasetPath = "/photo-spots-20261220.json";
// Descriptive labels for unnamed nodes. Numbers distinguish nearby positions in this catalogue.
const descriptions = new Map([
  [5258261096, "长白山天池北坡 · 观景点 01"],
  [5258261080, "长白山天池北坡 · 观景点 02"],
  [5258261088, "长白山天池北坡 · 观景点 03"],
  [5588941730, "万春亭附近 · 观景点 01"],
  [6633180186, "万春亭附近 · 观景点 02"],
]);
export type SpotRow = [
  number,
  string,
  string,
  number,
  number,
  "view" | "landmark",
  string,
  string,
  string,
];
export type Spot = {
  point: SelectedLocation;
  region: string;
  title: string;
  aliases: string[];
  context: string;
  kind: SpotRow[5];
  scene: PhotoScene;
  neighbor: string;
  localities: string;
  administration?: string;
  keywords: string[];
};
export type SpotQuery = {
  keyword: string;
  area: string;
  near?: SelectedLocation | null;
  scene?: PhotoScene | "";
};
export function fold(text: string) {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s·—_\-()（）]/gu, "");
}
type Areas = Record<string, [number, number, string, string, string]>;
export function buildLibrary(input: unknown, areas: Areas = {}) {
  if (!Array.isArray(input) || !input.length) throw Error("空机位库");
  const regions = new Map<string, Spot[]>(),
    all: Spot[] = [];
  const regionCodes = new Map(provinces.map((p) => [p.name, p.code]));
  for (const row of input) {
    if (!Array.isArray(row) || row.length !== 9) throw Error("机位格式错误");
    const [id, original, name, latitudeWgs84, longitudeWgs84, kind, more, neighbor, localities] =
      row as SpotRow;
    const entry = areas[id];
    const area =
      Array.isArray(entry) &&
      entry[0] === latitudeWgs84 &&
      entry[1] === longitudeWgs84 &&
      entry.slice(2).every((s) => typeof s === "string")
        ? entry
        : undefined;
    const province = area?.[2] || original;
    const region = regionCodes.get(province);
    if (
      !region ||
      !Number.isSafeInteger(id) ||
      id <= 0 ||
      !name ||
      ![name, more, neighbor, localities].every((s) => typeof s === "string") ||
      !Number.isFinite(latitudeWgs84) ||
      !Number.isFinite(longitudeWgs84) ||
      latitudeWgs84 < 3 ||
      latitudeWgs84 > 55 ||
      longitudeWgs84 < 72 ||
      longitudeWgs84 > 137 ||
      !["view", "landmark"].includes(kind)
    )
      throw Error("无效机位");
    // A coastal landmark such as 海月广场 needs its scenic context (三亚湾 / 椰梦长廊).
    const scene = inferScene(neighbor + " " + name);
    const nearby = neighbor.split(" ").at(-1);
    const displayName =
      name === "未命名观景点" && nearby ? descriptions.get(id) ?? nearby + "附近观景点" : name;
    const point: SelectedLocation = {
      id: "osm:" + id,
      province,
      scene,
      source: "manual",
      originalSource: "osm_viewpoint",
      name: displayName,
      displayName,
      latitudeWgs84,
      longitudeWgs84,
      dataStatus: "pending",
      coordinateSource:
        "机位库 · " + province + " · OSM " + (kind === "view" ? "观景点" : "地标参考") + " · WGS84",
    };
    const item = {
      point,
      region,
      title: fold(name),
      aliases: [...more.split(/[|;]/), descriptions.get(id) ?? ""].filter(Boolean).map(fold),
      context: fold(neighbor),
      kind,
      scene,
      neighbor,
      keywords: neighbor.split(" ").map(fold),
      administration: area?.[3],
      localities: area?.[4] || localities,
    };
    all.push(item);
    if (!regions.has(region)) regions.set(region, []);
    regions.get(region)!.push(item);
  }
  return { all, regions };
}
export type SpotLibrary = ReturnType<typeof buildLibrary>;
let cache: Promise<SpotLibrary> | undefined;
export function getBaseLibrary() {
  return (cache ??= Promise.all([
    fetch(datasetPath, { credentials: "omit" }),
    fetch("/photo-regions-20261220.json", { credentials: "omit" })
      .then(async (r) => (r.ok ? (await r.json()).areas : undefined))
      .catch(() => undefined),
  ])
    .then(async ([r, areas]) => {
      if (!r.ok) throw Error();
      return buildLibrary((await r.json()).rows, areas ?? {});
    })
    .catch(() => {
      cache = undefined;
      throw Error("机位库未加载，可继续在线查询或输入坐标。");
    }));
}
export function asViewpoint(s: Spot): Viewpoint {
  const p = s.point;
  return {
    name: p.name,
    province: p.province!,
    latitude: p.latitudeWgs84,
    longitude: p.longitudeWgs84,
    scene: s.scene,
    aliases: [s.neighbor, s.localities, ...s.aliases].filter(Boolean).join(" ").slice(0, 200),
  };
}
export function mergeCatalogue(base: SpotLibrary, changes: PublicViewpoints): SpotLibrary {
  const edits = new Map(changes.verified.map((p) => [p.id, p]));
  const excluded = new Set(changes.hidden);
  const all = base.all.filter((s) => !excluded.has(s.point.id) && !edits.has(s.point.id));
  const regions = new Map<string, Spot[]>();
  for (const [id, p] of edits) {
    if (excluded.has(id)) continue;
    const region = provinces.find((a) => a.name === p.province)?.code;
    if (!region) continue;
    const point: SelectedLocation = {
      id,
      name: p.name,
      displayName: p.name,
      source: "manual",
      originalSource: "reviewed_viewpoint",
      dataStatus: "verified",
      province: p.province,
      scene: p.scene,
      sceneLocked: true,
      latitudeWgs84: p.latitude,
      longitudeWgs84: p.longitude,
      coordinateSource: "机位库 · " + p.province + " · 人工核验 · WGS84",
    };
    all.push({
      point,
      region,
      title: fold(p.name),
      aliases: p.aliases
        .split(/[\s|,，;；]+/)
        .filter(Boolean)
        .map(fold),
      keywords: [],
      scene: p.scene,
      kind: "view",
      neighbor: "",
      localities: "",
      context: "",
    });
  }
  for (const item of all) {
    if (!regions.has(item.region)) regions.set(item.region, []);
    regions.get(item.region)!.push(item);
  }
  return { all, regions };
}
// Reuse the immutable dataset. Recheck moderations each time the picker opens.
let loading: Promise<SpotLibrary> | undefined;
export function getLibrary() {
  return (loading ??= Promise.all([
    getBaseLibrary(),
    publicApiFetch<PublicViewpoints>("/maps/viewpoints", { cache: "no-store" }),
  ])
    .then(([base, changes]) => mergeCatalogue(base, changes))
    .finally(() => {
      loading = undefined;
    }));
}
const byName = new Intl.Collator("zh-CN");
export function findSpots(library: SpotLibrary, opts: SpotQuery) {
  const { area, scene, near } = opts;
  const query = fold(opts.keyword);
  const pool = area === "near" || !area ? library.all : library.regions.get(area) ?? [];
  const found = [];
  const namedProvince = provinces.find((r) => query.startsWith(r.name));
  for (const s of pool) {
    if (scene && s.scene !== scene) continue;
    if (namedProvince && namedProvince.code !== s.region) continue;
    const { point: p, title, aliases, context } = s;
    const province = p.province!;
    const key = query.startsWith(province)
      ? query
          .slice(province.length)
          .replace(/^(?:(?:维吾尔|壮族|回族)?自治区|特别行政区|[省市])/, "")
      : query;
    const neighborhood = key
      ? [...s.keywords, ...s.localities.split(" "), ...aliases].filter(Boolean)
      : [];
    const qualified =
      key &&
      neighborhood.some((word) => {
        const prefix = fold(word).replace(/[市县区镇]$/, "");
        if (!prefix || !key.startsWith(prefix)) return false;
        const rest = key.slice(prefix.length).replace(/^[市县区镇]/, "");
        return (
          !!rest &&
          (title.includes(rest) || aliases.some((a) => a.includes(rest)) || context.includes(rest))
        );
      });
    const exact =
      title === key || aliases.includes(key) || title === query || aliases.includes(query);
    const directContext = !!key && s.keywords.includes(key);
    const partial = key && (title.includes(key) || aliases.some((a) => a.includes(key)));
    const related =
      key &&
      (qualified ||
        s.localities.includes(key) ||
        (context && (context.includes(key) || (s.keywords.at(-1) + title).includes(key))));
    if (key && !exact && !partial && !related) continue;
    const distance = near ? distanceMeters(near, p) : Infinity;
    if (area === "near" && distance > 10000) continue;
    const score =
      (exact ? 125 : qualified ? 94 : directContext ? 84 : partial ? 65 : related ? 45 : 0) +
      (key && title.startsWith(key) && /观景|摄影|拍摄|日出|日落/.test(title) ? 19 : 0) +
      (key && !exact && /停车场|售票|入口|游客中心|公交站|商店|饭店|酒店/.test(title) ? -36 : 0) +
      (s.kind === "view" ? 6 : 0) +
      (p.dataStatus === "verified" ? 22 : 0) +
      (/观景台|拍摄点|摄影点|摄影平台/.test(p.name) ? 4 : 0) +
      (title === "未命名观景点" ? -10 : 0) +
      (s.neighbor ? 5 : 0);
    found.push({ ...s, distance, score, related: Boolean(related && !exact && !partial) });
  }
  return found.sort(
    (a, b) =>
      (area === "near" && !query ? a.distance - b.distance : 0) ||
      b.score - a.score ||
      a.distance - b.distance ||
      byName.compare(a.title, b.title),
  );
}
