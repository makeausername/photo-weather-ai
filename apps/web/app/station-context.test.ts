import { expect, it } from "vitest";
import { choiceForStation } from "../components/glow-conditions";
import {
  parsePoint,
  sceneContext,
  unnamedStation,
  nearbyTitle,
  shortNearbyTitle,
  stationLandform,
  type TerrainEvidence,
} from "../components/position-tools";
import { momentKey, rememberMoment, selectWeatherHour } from "../components/finder-state";
import { parseLocalLibrary } from "../components/free-weather-data";
import { coordinateOnly } from "../components/selected-location";

const station = (lat: number, lon: number, name = "") =>
  parsePoint(lat + "," + lon, "lat", "WGS84", name);
const evidence = (
  elevation: number,
  low: number,
  high: number,
  nearRelief: number,
  seaLevelPatch = false,
): TerrainEvidence => ({
  elevation,
  low,
  high,
  nearRelief,
  seaLevelPatch,
  rays: 360,
  dataset: "local",
  ridgeBearing: 30,
});
it("uses WGS84 identifiers for old and new unnamed locations without renaming explicit entries", () => {
  const h = station(45.75, 126.64),
    l = station(29.65, 91.13);
  expect(unnamedStation(l)).toBe(true);
  expect(h.name).not.toBe(l.name);
  const old = { ...l, name: "坐标位置", displayName: "坐标位置" };
  expect(parseLocalLibrary(JSON.stringify({ recent: [old] })).recent[0]).toMatchObject({
    name: l.name,
    displayName: l.name,
    latitudeWgs84: l.latitudeWgs84,
  });
  expect(unnamedStation(station(29.65, 91.13, "坐标位置"))).toBe(false);
  expect(nearbyTitle("中国西藏自治区拉萨市城关区附近")).toBe("西藏自治区拉萨市城关区附近");
  expect(nearbyTitle("未知")).toBeUndefined();
  expect(
    coordinateOnly({ ...h, originalSource: "tianditu", name: "third-party result" }).name,
  ).toBe(h.name);
});
it("distinguishes coastal, urban, mountain and flat cases without equating low ground to sea", () => {
  expect(
    sceneContext(station(37.88, 112.55), evidence(790, 760, 820, 7), "山西省太原市小店区附近")
      .landform,
  ).toBe("平缓地形");
  const sanya = station(18.30021, 109.3393);
  expect(sceneContext(sanya, evidence(8, 0, 420, 14, true)).scene).toBe("coast");
  expect(sceneContext(sanya, evidence(8, 0, 420, 14, false)).scene).toBe("general");
  expect(sceneContext(station(45.75, 126.64), evidence(134, 96, 176, 9)).landform).toBe("平缓地形");
  expect(
    sceneContext(
      station(29.65, 91.13),
      evidence(3656, 3639, 4402, 8),
      "拉萨市城关区北京中路街道附近",
    ).scene,
  ).toBe("city");
  expect(
    sceneContext(station(44.49419, 81.13318, "揽胜台"), evidence(2427, 1649, 2582, 63)).scene,
  ).toBe("mountain");
  expect(sceneContext(station(30.1347, 118.164, "黄山光明顶"))).toMatchObject({
    scene: "mountain",
    landform: "地形待确认",
    valley: false,
  });
  expect(
    sceneContext(station(33.72084, 111.64365, "老君山金顶"), evidence(2163, 830, 2200, 53)).valley,
  ).toBe(true);
  expect(
    sceneContext(
      { ...sanya, sceneLocked: true, scene: "lake" },
      evidence(8, 0, 420, 14, true),
      "某海岸",
    ).scene,
  ).toBe("lake");
  expect(
    sceneContext(
      { ...sanya, dataStatus: "verified", scene: "night" },
      evidence(8, 0, 420, 14, true),
    ).scene,
  ).toBe("night");
});
it("separates the observer landform from a lake, a snow peak or an urban subject", () => {
  const point = station(44.494193, 81.133178);
  const dem = evidence(2427, 1649, 2582, 63);
  const lake = sceneContext({ ...point, name: "揽胜台", scene: "lake" }, dem);
  expect(lake).toMatchObject({ landform: "山地高处", scene: "lake", area: "谷地" });
  expect(lake.tip).toContain("不代表水面风速");
  expect(sceneContext(point, dem).landform).toBe(lake.landform);
  expect(sceneContext({ ...point, scene: "city", sceneLocked: true }, dem).landform).toBe(
    lake.landform,
  );
  expect(
    sceneContext(
      { ...point, scene: "snow", dataStatus: "verified" },
      evidence(2000, 1900, 3800, 34),
    ),
  ).toMatchObject({ landform: "山谷低处", scene: "snow" });
  expect(stationLandform(evidence(3656, 3639, 4402, 8))).toBe("谷底平地");
  expect(stationLandform(evidence(8, -2, 415, 14, true))).toBe("近海低地");
  expect(stationLandform(evidence(134, 96, 176, 9))).toBe("平缓地形");
  expect(stationLandform()).toBe("地形待确认");
  expect(stationLandform(evidence(12, 90, 10, 7))).toBe("地形待确认");
});
it.each([
  ["海南省三亚市天涯区天涯镇天涯海角游览区天涯海角石刻附近", "天涯海角石刻附近"],
  ["黑龙江省哈尔滨市南岗区花园街道木介街20号西北约67米附近", "木介街20号附近"],
  ["西藏自治区拉萨市城关区八廓街道江苏路13号附近", "江苏路13号附近"],
  ["新疆维吾尔自治区博尔塔拉蒙古自治州博乐市小营盘镇附近", "小营盘镇附近"],
  ["北京市东城区天坛公园附近", "天坛公园附近"],
  ["天涯海角附近", "天涯海角附近"],
])("keeps the landmark in %s", (full, short) => expect(shortNearbyTitle(full)).toBe(short));
it("preserves explicit dates but recomputes automatic shooting windows on station change", () => {
  const manual = { date: "2026-12-22", automatic: false, phase: "sunset" } as const;
  expect(choiceForStation(manual)).toEqual(manual);
  expect(choiceForStation({ ...manual, automatic: true })).toEqual({ automatic: true });
  expect(choiceForStation({})).toEqual({ automatic: true });
});
it("keeps one composition per exact coordinate, local date and timezone, clearing only the minute on explicit weather changes", () => {
  const key = (lat = 33.72084, date = "2026-12-22", zone = "Asia/Shanghai") =>
    momentKey(lat, 111.64365, date, zone);
  const first = rememberMoment(new Map(), key(), {
    mm: 24,
    center: { azimuth: 225.3, altitude: 0 },
    instant: Date.parse("2026-12-22T17:28:00+08:00"),
    grid: false,
  });
  for (const other of [
    key(33.720841),
    key(undefined, "2026-12-23"),
    key(undefined, undefined, "UTC"),
  ])
    expect(first.has(other)).toBe(false);
  const next = rememberMoment(first, key(), selectWeatherHour("2026-12-22T18:00:00+08:00"));
  expect(next.get(key())).toMatchObject({
    mm: 24,
    grid: false,
    instant: undefined,
    center: { azimuth: 225.3 },
  });
  expect(first.get(key())?.instant).toBeDefined();
});
