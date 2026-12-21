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
type Spot = {
  point: SelectedLocation;
  region: string;
  title: string;
  aliases: string[];
  context: string;
  kind: SpotRow[5];
  scene: PhotoScene;
  neighbor: string;
  localities: string;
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
export function buildLibrary(input: unknown) {
  if (!Array.isArray(input) || !input.length) throw Error("空机位库");
  const regions = new Map<string, Spot[]>(),
    all: Spot[] = [];
  const regionCodes = new Map(provinces.map((p) => [p.name, p.code]));
  for (const row of input) {
    if (!Array.isArray(row) || row.length !== 9) throw Error("机位格式错误");
    const [id, province, name, latitudeWgs84, longitudeWgs84, kind, more, neighbor, localities] =
      row as SpotRow;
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
    const scene = inferScene(neighbor + " " + name);
    const nearby = neighbor.split(" ").at(-1) || localities.split(" ")[0];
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
      localities,
    };
    all.push(item);
    if (!regions.has(region)) regions.set(region, []);
    regions.get(region)!.push(item);
  }
  return { all, regions };
}
export type SpotLibrary = ReturnType<typeof buildLibrary>;
let cache: Promise<SpotLibrary> | undefined;
export function getLibrary() {
  return (cache ??= fetch(datasetPath, { credentials: "omit" })
    .then(async (r) => {
      if (!r.ok) throw Error();
      return buildLibrary((await r.json()).rows);
    })
    .catch(() => {
      cache = undefined;
      throw Error("机位库未加载，可继续在线查询或输入坐标。");
    }));
}
const byName = new Intl.Collator("zh-CN");
export function findSpots(library: SpotLibrary, opts: SpotQuery) {
  const { area, scene, near } = opts;
  const query = fold(opts.keyword);
  const pool = area === "near" || !area ? library.all : library.regions.get(area) ?? [];
  const found = [];
  for (const s of pool) {
    if (scene && s.scene !== scene) continue;
    const { point: p, title, aliases, context } = s;
    const province = p.province!;
    const key = query.startsWith(province)
      ? query.slice(province.length).replace(/^[省市]/, "")
      : query;
    const exact =
      title === key || aliases.includes(key) || title === query || aliases.includes(query);
    const directContext = !!key && s.keywords.includes(key);
    const partial = key && (title.includes(key) || aliases.some((a) => a.includes(key)));
    const related =
      key &&
      (s.localities.includes(key) ||
        (context && (context.includes(key) || (s.keywords.at(-1) + title).includes(key))));
    if (key && !exact && !partial && !related) continue;
    const distance = near ? distanceMeters(near, p) : Infinity;
    if (area === "near" && distance > 10000) continue;
    const score =
      (exact ? 100 : directContext ? 79 : partial ? 65 : related ? 45 : 0) +
      (s.kind === "view" ? 6 : 0) +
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
