import { checkViewpointRegion } from "@photo-weather/shared";
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { findSpots, buildLibrary, datasetPath } from "../components/spot-library";
import {
  parseRows,
  parseTrack,
  importSelection,
  trackPreview,
  readPoints,
} from "../components/point-import";
import { inferScene, terrainAdvice, parsePoint } from "../components/position-tools";
import { ranking, placeAddress } from "../components/location-lookup";

describe("field library", () => {
  it("ships attributed, spatially valid data across all regions and returns unverified points", () => {
    const data = JSON.parse(
      readFileSync(new URL("../public" + datasetPath, import.meta.url), "utf8"),
    );
    expect(data.license).toBe("ODbL-1.0");
    const db = buildLibrary(data.rows);
    expect(
      db.all
        .filter(
          ({ point: p }) =>
            checkViewpointRegion({
              province: p.province!,
              latitude: p.latitudeWgs84,
              longitude: p.longitudeWgs84,
            }).conflict,
        )
        .map((s) => s.point.id),
    ).toEqual([]);
    expect(findSpots(db, { keyword: "重庆洪崖洞", area: "" })[0]?.scene).toBe("night");
    expect(
      findSpots(db, { keyword: "新疆维吾尔自治区赛里木湖", area: "" })[0]?.point.province,
    ).toBe("新疆");
    expect(db.regions.size).toBe(34);
    expect(db.all.length).toBeGreaterThan(4000);
    expect(new Set(db.all.map((p) => p.point.id)).size).toBe(db.all.length);
    for (const [keyword, province] of [
      ["老君山金顶", "河南"],
      ["黄山光明顶", "安徽"],
      ["天涯海角", "海南"],
      ["万春亭", "北京"],
      ["三亚湾椰梦长廊", "海南"],
      ["长白山天池", "吉林"],
      ["赛里木湖", "新疆"],
      ["布达拉宫", "西藏"],
    ] as const) {
      const [found] = findSpots(db, { keyword, area: "" });
      expect(found?.point, keyword).toMatchObject({ province, dataStatus: "pending" });
    }
    const [hainan] = findSpots(db, { keyword: "椰梦长廊", area: "156460000" });
    expect(hainan?.related).toBe(true);
    expect(hainan?.scene).toBe("coast");
    expect(findSpots(db, { keyword: "椰梦长廊", area: "156410000" })).toHaveLength(0);
    const near = parsePoint("30.1347 118.164", "lat", "WGS84", "");
    const matches = findSpots(db, { near, keyword: "", area: "near" });
    expect(matches[0]?.distance).toBeLessThan(20);
    expect(matches.every((p) => p.distance <= 10000)).toBe(true);
  });
  it("rejects malformed nodes", () =>
    expect(() => buildLibrary([[1, "北京", "山顶", 116, 39, "view", "", "", ""]])).toThrow());
});
describe("verified search regressions", () => {
  it.each([
    ["黄山光明顶", "光明顶", "黄山光明顶山庄"],
    ["长白山天池", "长白山天池（白头山天池）", "长白山天池烧烤店"],
    ["长白山天池", "长白山天池（白头山天池）", "长白山天池特产"],
    ["天涯海角", "天涯海角石刻", "天涯海角-公交站"],
    ["老君山", "老君山景区", "老君山旅行社"],
  ])("prefers viewpoint for %s over commercial matches", (q, target, other) => {
    const rank = (name: string) => ranking(q, { name, locationType: "poi" });
    expect(rank(target)).toBeGreaterThan(rank(other));
  });
  it("uses address evidence and removes redundant labels", () => {
    expect(
      ranking("天涯海角", {
        name: "天涯海角",
        address: "鹿岭路6号三亚悦榕庄",
        locationType: "poi",
      }),
    ).toBeLessThan(ranking("天涯海角", { name: "天涯海角石刻", locationType: "poi" }));
    expect(
      placeAddress({
        province: "北京市",
        city: "北京市",
        district: null,
        address: "北京市 · 北京市",
      }),
    ).toBe("北京市");
  });
  it("keeps relief evidence independent of composition advice", () => {
    const sample = {
      low: 100,
      high: 900,
      elevation: 125,
      ridgeBearing: 300,
      rays: 349,
      nearRelief: 2,
      dataset: "demo",
    };
    expect(terrainAdvice(sample, inferScene("老君山景区"))).toContain("山脚");
    for (const name of ["赛里木湖", "长白山天池", "布达拉宫广场", "天涯海角石刻", "地图选点"]) {
      const note = terrainAdvice(sample, inferScene(name));
      expect(note).not.toContain("山脚");
      expect(note).toContain("缺少");
    }
    expect(terrainAdvice(sample, "lake")).toContain("水面");
    expect(terrainAdvice({ ...sample, nearRelief: 123 }, "city")).toContain("陡峭");
  });
});
describe("private imports", () => {
  it("honors named columns and system conversions without swapping ambiguous axes", () => {
    const rows = parseRows(
      "\ufeff名称,经度,纬度\n景山,116.39,39.92\n湖岸,81.36,44.57",
      "lat",
      "WGS84",
    );
    expect(rows[1]).toMatchObject({ title: "湖岸", lat: 44.57, lng: 81.36 });
    expect(parseRows("85 30 山谷", "lng", "WGS84")[0]?.lat).toBe(30);
    const input = parseRows("39.92,116.39", "lat", "GCJ-02")[0]!;
    expect(importSelection(input, "coords", "GCJ-02").longitudeWgs84).toBeCloseTo(
      parsePoint("39.92,116.39", "lat", "GCJ-02", "").longitudeWgs84,
      6,
    );
  });
  it("rejects bad files, partial rows and oversized lists", async () => {
    expect(() => parseTrack("<!DOCTYPE gpx><gpx/>")).toThrow("外部声明");
    expect(() => parseTrack('<!ENTITY x "text"><gpx/>')).toThrow("外部声明");
    for (const row of [
      "",
      "纬度,经度",
      "33,111\nNaN,123",
      "10,,x",
      "-96,115",
      "32,105\n".repeat(5001),
    ])
      expect(() => parseRows(row, "lat", "WGS84")).toThrow();
    await expect(
      readPoints({ size: 65 * 1024 ** 2 } as File, "photo", "lat", "WGS84"),
    ).rejects.toThrow("64 MB");
  });
  it("separates track segments and does not use GPX elevation as DEM", () => {
    const path = [0, 1, 2, 3].map((i) => ({
      lat: 30 + i,
      lng: 91 + i,
      title: "机位",
      segment: i < 2 ? 1 : 2,
      alt: 120,
    }));
    expect(trackPreview(path).path.match(/M/g)).toHaveLength(2);
    expect(importSelection(path[1]!, "gpx", "WGS84").elevationMeters).toBeUndefined();
  });
});
