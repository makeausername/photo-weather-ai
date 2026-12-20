import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ForecastCalculationResult } from "@photo-weather/shared";
import { describe, expect, it } from "vitest";
import {
  restoreChoice,
  readViewChoice,
  glowConditions,
  selectWindow,
} from "../components/glow-conditions";
import { GlowPanel } from "../components/glow-panel";

Object.assign(globalThis, { React });
const day = "2026-12-19",
  tomorrow = "2026-12-20";
const local = (time: string, date = day) => date + "T" + time + ":00+08:00";
const noon = Date.parse(local("12:00"));
function sample() {
  return {
    isMock: false,
    weatherDataMode: "real",
    weatherEvidenceStatus: "sufficient",
    calendarBasis: { timezone: "Asia/Shanghai" },
    targetDates: [day, tomorrow],
    forecastStart: local("05:00"),
    forecastEnd: local("12:00", tomorrow),
    glowAnalysis: {
      dailyGlow: [{ date: day, keyReason: "不能用于时段的全天判断" }],
      canonicalWindows: [
        {
          date: tomorrow,
          phase: "sunrise",
          eventAt: local("07:34", tomorrow),
          bestStartAt: local("07:15", tomorrow),
          bestEndAt: local("07:50", tomorrow),
          practicalSuitabilityScore: 73,
        },
        {
          date: day,
          phase: "sunrise",
          eventAt: local("07:33"),
          bestStartAt: local("07:15"),
          bestEndAt: local("07:42"),
          practicalSuitabilityScore: 88,
        },
        {
          date: day,
          phase: "sunset",
          eventAt: local("17:27"),
          bestStartAt: local("17:17"),
          bestEndAt: local("17:44"),
          practicalSuitabilityScore: 67,
          recommendationLabel: "值得等待",
          confidence: 80,
        },
        {
          date: tomorrow,
          phase: "sunset",
          eventAt: local("17:28", tomorrow),
          unavailableReason: "missing_weather_in_solar_geometry_window",
          practicalSuitabilityScore: 92,
        },
      ],
    },
    astroSummaries: [{ date: day, sunriseAzimuth: 118.2, sunsetAzimuth: 242.1 }],
    professionalHourlyData: [
      { time: local("08:00"), cloudLowPercent: 90 },
      {
        time: local("17:00"),
        cloudLowPercent: 0,
        cloudHighPercent: 20,
        windSpeedMs: 1.2,
        visibilityMeters: 22400,
      },
      {
        time: local("18:00"),
        cloudLowPercent: 10,
        cloudHighPercent: 40,
        windSpeedMs: 2.2,
        visibilityMeters: null,
      },
      { time: local("19:00"), cloudLowPercent: 100 },
    ],
  } as unknown as ForecastCalculationResult;
}

describe("逐光首页的观测时段", () => {
  it("orders active and upcoming windows by timestamp, ignoring expired ones", () => {
    expect(selectWindow(sample(), noon)).toEqual({ date: day, phase: "sunset" });
    expect(selectWindow(sample(), Date.parse(local("17:30"))).phase).toBe("sunset");
    expect(selectWindow(sample(), Date.parse(local("17:45")))).toEqual({
      date: tomorrow,
      phase: "sunrise",
    });
  });
  it("keeps a manually selected day and phase, without inventing data", () => {
    const selected = selectWindow(sample(), noon, { date: tomorrow, phase: "sunset" });
    expect(selected).toEqual({ date: tomorrow, phase: "sunset" });
    const item = glowConditions(sample(), tomorrow, "sunset", noon);
    expect(item.score).toBeUndefined();
    expect(item.span).toBe("暂无可用窗口");
    expect(item.direction).toBe("方位待确认");
    expect(item.low).toBe("—");
  });
  it("separates first and last days, and measures conditions around the actual evening event", () => {
    const item = glowConditions(sample(), day, "sunset", noon);
    expect(item).toMatchObject({
      score: 67,
      high: "30%",
      low: "5%",
      mid: "—",
      visibility: "22.4",
      wind: "1.7",
      span: "17:17–17:44",
      azimuth: 242,
      verdict: "值得等待",
    });
    expect(glowConditions(sample(), day, "sunrise", noon)).toMatchObject({
      low: "90%",
      verdict: "时段已过",
      ended: true,
    });
  });
  it("does not use mock or insufficient weather to recommend a trip", () => {
    for (const patch of [{ isMock: true }, { weatherEvidenceStatus: "insufficient" as const }]) {
      const item = glowConditions({ ...sample(), ...patch }, day, "sunset", noon);
      expect(item.score).toBeUndefined();
      expect(item.verdict).toBe("资料不足");
    }
  });
  it("restores only recognized preferences and rejects dates not in this response", () => {
    const state = readViewChoice(
      new URLSearchParams("pwDay=2026-12-20&pwRange=7d&pwPhase=sunrise&lat=28"),
    );
    expect(state).toEqual({ date: tomorrow, phase: "sunrise", horizon: "7d" });
    expect(selectWindow(sample(), noon, { date: "2026-02-31" })).toEqual({
      date: day,
      phase: "sunset",
    });
    expect(readViewChoice(new URLSearchParams("pwDay=x&pwRange=8d&pwPhase=blue"))).toEqual({
      date: undefined,
      horizon: undefined,
      phase: undefined,
    });
  });
  it("follows the next window only for an automatic choice, including on reload", () => {
    const after = Date.parse(local("18:00"));
    const params = new URLSearchParams("pwDay=" + day + "&pwRange=7d&pwPhase=sunset&pwAuto=1");
    const restored = restoreChoice(new URLSearchParams(), params);
    expect(restored.horizon).toBe("7d");
    expect(selectWindow(sample(), after, restored)).toEqual({ date: tomorrow, phase: "sunrise" });
    const manual = restoreChoice(new URLSearchParams("pwDay=" + day + "&pwPhase=sunset"), params);
    expect(selectWindow(sample(), after, manual)).toEqual({ date: day, phase: "sunset" });
    expect(manual.automatic).toBe(false);
    expect(restoreChoice(new URLSearchParams("pwRange=48h"), params).horizon).toBe("48h");
  });
  it("suppresses a stale score and highlights only the best remaining valid window", () => {
    const data = sample();
    expect(
      glowConditions({ ...data, weatherDataFreshness: "stale" }, day, "sunset", noon).score,
    ).toBeUndefined();
    const html = renderToStaticMarkup(
      <GlowPanel
        result={data}
        now={noon}
        date={day}
        phase="sunset"
        controls={null}
        status={null}
        report="/forecast"
        onSelect={() => {}}
      />,
    );
    expect(html).toContain("最高分 · 12/20 朝霞 73");
    expect(html.match(/data-best="true"/g)).toHaveLength(1);
  });
  it("renders the same window for the hero and the comparison matrix", () => {
    const html = renderToStaticMarkup(
      <GlowPanel
        result={sample()}
        now={noon}
        date={day}
        phase="sunset"
        controls={null}
        status={null}
        report="/forecast"
        onSelect={() => {}}
      />,
    );
    expect(html).toContain("17:17–17:44");
    expect(html).toContain("242°");
    expect(html).toContain("值得等待");
    expect(html).not.toContain("不能用于时段的全天判断");
    expect(html).not.toContain("missing_weather");
    expect(html).toContain("晚霞拍摄条件");
    expect(html).toContain("朝晚霞对照");
  });
});
