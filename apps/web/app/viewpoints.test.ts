import { groupSpots } from "../components/spot-groups";
import { it, expect, describe } from "vitest";
import { buildLibrary, findSpots, mergeCatalogue } from "../components/spot-library";
import { browserPlaces, groupPlaces } from "../components/location-lookup";
import { terrainScene, inferScene, parsePoint } from "../components/position-tools";
const original = buildLibrary([
  [101, "海南", "天涯海角", 18.292624, 109.345045, "landmark", "", "三亚 天涯海角", "天涯区"],
  [102, "海南", "海边石刻", 18.291, 109.35, "view", "", "", ""],
]);
const p = {
  id: "osm:101",
  name: "天涯海角日落台",
  latitude: 18.291,
  longitude: 109.342,
  aliases: "天涯海角 海边日落",
  province: "海南",
  scene: "coast" as const,
};
describe("catalogue correction and discovery", () => {
  it.each([
    ["洪崖洞观景点", "night"],
    ["重庆山城夜景机位", "night"],
    ["梅里雪山观景台", "snow"],
    ["老虎嘴梯田观景台", "terrace"],
    ["故宫角楼", "heritage"],
    ["长白山天池", "lake"],
    ["华山西峰", "mountain"],
  ])("recognizes %s", (name, scene) => expect(inferScene(name)).toBe(scene));
  it("ranks a nearby scenic result above an unrelated identical name and an entrance", () => {
    const places = browserPlaces({
      places: [
        { name: "天涯海角", lonlat: "121.37662,31.21787" },
        { name: "天涯海角游览区", lonlat: "109.38,18.29" },
        { name: "天涯海角景区出口", lonlat: "109.345,18.293" },
      ],
    });
    expect(groupPlaces("天涯海角", places, original.all[0]!.point)[0]?.primary.name).toBe(
      "天涯海角游览区",
    );
  });
  it("folds only adjacent identically named library positions, preserving every coordinate", () => {
    const library = buildLibrary(
      [30.00198, 30.00202, 30.01].map((lat, i) => [
        i + 1,
        "安徽",
        "观日台",
        lat,
        118,
        "view",
        "",
        "",
        "",
      ]),
    );
    const groups = groupSpots(findSpots(library, { keyword: "观日台", area: "" }));
    expect(groups.length).toBe(2);
    expect(groups[0]?.nearby[0]?.point.latitudeWgs84).toBe(30.00202);
  });
  it("replaces corrected coordinates without mutating the original, removes withdrawn rows, and includes custom entries", () => {
    const db = mergeCatalogue(original, {
      verified: [p, { ...p, id: "custom:test", name: "新拍摄位置", aliases: "新机位" }],
      hidden: ["osm:102"],
    });
    expect(db.all).toHaveLength(2);
    expect(findSpots(db, { keyword: "天涯海角", area: "" })[0]?.point).toMatchObject({
      id: p.id,
      dataStatus: "verified",
      latitudeWgs84: p.latitude,
    });
    expect(findSpots(db, { keyword: "海边石刻", area: "" })).toHaveLength(0);
    expect(findSpots(db, { keyword: "新机位", area: "" })[0]?.point.id).toBe("custom:test");
    expect(
      findSpots(original, { keyword: "海南省三亚市天涯海角", area: "" })[0]?.point.latitudeWgs84,
    ).toBe(18.292624);
  });
  it("ranks close names and preserves all distinct coordinates in collapsible groups", () => {
    const results = browserPlaces({
      places: [
        { name: "天涯海角", lonlat: "119.48714,31.44054" },
        { name: "天涯海角游览区", lonlat: "109.34421,18.29512" },
        { name: "天涯海角游览区", lonlat: "109.34422,18.29513" },
        { name: "天涯海角店", lonlat: "109.34422,18.29513" },
      ],
    });
    const groups = groupPlaces("天涯海角", results, original.all[0]!.point);
    expect(groups).toHaveLength(3);
    expect(groups[0]?.primary.name).toBe("天涯海角游览区");
    expect(groups[0]?.others).toHaveLength(1);
    expect(groups.at(-1)?.primary.name).toBe("天涯海角店");
  });
  it("groups multiple positions of a single lake while preserving distant namesakes", () => {
    const places = ["81.35804,44.57668", "81.03850,44.60951", "119,33"].map((lonlat) => ({
      name: "赛里木湖",
      address: "新疆博乐市赛里木湖",
      lonlat,
    }));
    const groups = groupPlaces("赛里木湖", browserPlaces({ places }));
    expect(groups).toHaveLength(2);
    expect(groups[0]?.spread).toBe(true);
  });
  it("respects manual overrides and uses relief to interpret bridges and unlabeled points", () => {
    const data = {
      low: 2000,
      high: 2800,
      elevation: 2700,
      rays: 360,
      dataset: "test",
      nearRelief: 90,
      ridgeBearing: 170,
    };
    const pt = parsePoint("44 81", "lat", "WGS84", "地图选点");
    expect(inferScene("果子沟大桥观景点")).toBe("valley");
    expect(terrainScene({ ...pt, name: "大桥" }, data)).toBe("valley");
    expect(terrainScene(pt, data)).toBe("mountain");
    expect(terrainScene(pt, { ...data, elevation: 2040 })).toBe("valley");
    expect(terrainScene({ ...pt, scene: "city", sceneLocked: true }, data)).toBe("city");
    expect(terrainScene({ ...pt, name: "赛里木湖" }, data)).toBe("lake");
  });
});
