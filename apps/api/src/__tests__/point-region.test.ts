import { describe, it, expect } from "vitest";
import { issuerScope, matchAlerts, regionLabel } from "@photo-weather/shared";
import { classifyPolygon, resolveRegion } from "../point-region.js";

describe("WGS84 national administrative index", () => {
  it.each([
    [31.23962, 121.496037, "上海市", "浦东新区"],
    [29.57199, 106.571382, "重庆市", "两江新区"],
    [33.720844, 111.643645, "河南省", "栾川县"],
    [29.65, 91.13, "西藏自治区", "城关区"],
    [45.75, 126.64, "黑龙江省", "南岗区"],
    [20.02, 110.33, "海南省", "龙华区"],
    [39.91, 116.39, "北京市", "东城区"],
    [25.05, 121.5, "台湾", "三重区"],
    [22.3, 114.17, "香港", "油尖旺区"],
    [22.195, 113.54, "澳门", "大堂区"],
  ] as const)("resolves %s %s", (latitude, longitude, province, district) => {
    expect(resolveRegion({ latitude, longitude })).toMatchObject({
      province,
      district,
      status: "district",
    });
  });
  it("keeps both sides of a border, holes and points outside coverage honest", () => {
    const region = resolveRegion({ latitude: 44.494193, longitude: 81.133178 });
    expect(region.status).toBe("boundary");
    expect(regionLabel(region)).toContain("霍城县");
    expect(regionLabel(region)).toContain("博乐市");
    expect(issuerScope("霍城县气象台", region)).toBe("boundary");
    expect(issuerScope("新疆维吾尔自治区气象台", region)).toBe("province");
    expect(resolveRegion({ latitude: 0, longitude: 0 }).status).toBe("unknown");
    const polygon = [
      new Int32Array([0, 0, 900, 0, 900, 900, 0, 900, 0, 0]),
      new Int32Array([100, 100, 800, 100, 800, 800, 100, 800, 100, 100]),
    ];
    expect(classifyPolygon(polygon, 400, 400, 1)).toBe("outside");
    expect(classifyPolygon(polygon, 105, 400, 1)).toBe("near");
    expect(classifyPolygon(polygon, 50, 50, 1)).toBe("inside");
  });
  it("keeps serious cross-jurisdiction alerts, removes duplicates and expired items", () => {
    const region = resolveRegion({ latitude: 33.720844, longitude: 111.643645 });
    expect(issuerScope("栾川县气象台", region)).toBe("local");
    expect(issuerScope("洛阳市气象台", region)).toBe("city");
    expect(issuerScope("河南省气象台", region)).toBe("province");
    expect(issuerScope(undefined, region)).toBe("unknown");
    const now = Date.parse("2026-12-21T10:00:00Z");
    const alert = {
      id: "1",
      level: "yellow" as const,
      startsAt: new Date(now - 1000).toISOString(),
      endsAt: new Date(now + 1000).toISOString(),
      description: "",
      title: "大风",
      senderName: "栾川县气象台",
    };
    const alerts = matchAlerts(
      [
        alert,
        { ...alert, id: "2", senderName: "嵩县气象台", level: "red" },
        { ...alert, id: "expired", endsAt: new Date(now).toISOString() },
        { ...alert, issuedAt: new Date(now).toISOString(), title: "更新" },
      ],
      region,
      now,
    );
    expect(alerts.map((a) => [a.scope, a.title])).toEqual([
      ["other", "大风"],
      ["local", "更新"],
    ]);
  });
});
