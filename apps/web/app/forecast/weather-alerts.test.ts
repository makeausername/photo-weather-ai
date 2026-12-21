import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ForecastCalculationResult } from "@photo-weather/shared";
import { WeatherAlerts } from "./weather-alerts";

const testGlobal = globalThis as typeof globalThis & { React: typeof React };
testGlobal.React = React;

const basis = { calendarBasis: { timezone: "Asia/Shanghai" } };
function render(result: Partial<ForecastCalculationResult>): string {
  return renderToStaticMarkup(
    React.createElement(WeatherAlerts, {
      result: { ...basis, ...result } as ForecastCalculationResult,
    }),
  );
}
describe("official weather warning display", () => {
  it("distinguishes unavailable warnings from a successful empty response", () => {
    expect(render({ weatherAlertsStatus: "available", weatherAlerts: [] })).toBe("");
    expect(render({ weatherAlertsStatus: "unavailable", weatherAlerts: [] })).toContain(
      "天气预警暂未获取",
    );
  });
  it("summarizes by issuer and keeps the original warning accessible", () => {
    const a = {
      id: "1",
      title: "暴雪预警",
      level: "orange" as const,
      startsAt: "2026-12-20T10:00:00Z",
      description: "封路",
      issuedAt: "2026-12-20T09:00:00Z",
    };
    const html = render({
      pointRegion: {
        province: "新疆维吾尔自治区",
        version: "20261220",
        status: "boundary",
        candidates: ["博乐市", "霍城县"],
      },
      weatherAlerts: [
        { ...a, scope: "boundary" },
        { ...a, id: "2", scope: "province" },
      ],
    });
    expect(html).toContain("共 2 条");
    expect(html).toContain("交界地区发布 1");
    expect(html).toContain("省级发布 1");
    expect(html).toContain("博乐市 / 霍城县");
    expect(html).toContain("封路");
    expect(html).toContain("17:00");
  });
  it("shows warning instructions, localized validity and required attribution safely", () => {
    const html = render({
      weatherAlertsStatus: "available",
      weatherAlerts: [
        {
          id: "warning",
          level: "orange",
          title: "大风橙色预警",
          description: "<script>大风</script>",
          startsAt: "2026-09-30T02:00:00Z",
          endsAt: "2026-09-30T10:00:00Z",
          senderName: "当地气象部门",
          instruction: "暂停户外高山拍摄。",
          attributions: ["官方天气预警来源"],
        },
      ],
    });
    expect(html).toContain("大风橙色预警");
    expect(html).toContain("暂停户外高山拍摄。");
    expect(html).toContain("当地气象部门");
    expect(html).toContain("10:00");
    expect(html).toContain("18:00");
    expect(html).toContain("官方天气预警来源");
    expect(html).not.toContain("<script>");
  });
});
