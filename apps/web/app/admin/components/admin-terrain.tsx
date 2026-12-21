"use client";
import { useState, useEffect, type FormEvent } from "react";
import Link from "next/link";
import type { ForecastCalculationResult } from "@photo-weather/shared";
import { useMountain } from "../../../components/mountain-panel";
import {
  selectedLocationFromBrowserGeolocation,
  buildForecastRequestPayload,
  type SelectedLocation,
} from "../../../components/selected-location";
import { requestForecastCalculation } from "../../forecast/forecast-request-client";
import { AdminIcon } from "./admin-icon";
import { useAdminHref, useAdminPreview } from "./admin-data-context";
import { shanghai } from "./admin-operations";

const meters = (n?: number | null) => (n == null ? "待确认" : n.toLocaleString("zh-CN") + " m");
function ElevationPlot({ points, bearing }: { points: number[]; bearing?: number }) {
  const mid = points[Math.floor(points.length / 2)];
  const title = bearing == null ? "东西向地形剖面" : "谷地方向剖面";
  const low = Math.min(...points),
    high = Math.max(...points);
  const line = points
    .map(
      (h, i) =>
        (i ? "L" : "M") +
        (i * 600) / (points.length - 1) +
        " " +
        (130 - (120 * (h - low)) / Math.max(1, high - low)),
    )
    .join(" ");
  return (
    <section className="ops-card ops-profile">
      <div className="ops-title">
        <h2>{title}</h2>
        <span>{points.length} 个采样点</span>
      </div>
      <p className="ops-meta">
        最低 {meters(low)} · 最高 {meters(high)} · 中心 {meters(mid)}
      </p>
      <svg
        viewBox="0 0 600 150"
        preserveAspectRatio="none"
        role="img"
        aria-label={title + "，机位海拔 " + meters(mid)}
      >
        <path d={line + "V150H0Z"} fill="currentColor" opacity=".14" />
        <path
          d={line}
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          vectorEffect="non-scaling-stroke"
        />
        <path d="M300 0v150" stroke="currentColor" strokeDasharray="5 5" />
      </svg>
      <div className="ops-title">
        <span>{bearing != null ? ((bearing + 180) % 360) + "°" : "西"} 5 km</span>
        <b>机位</b>
        <span>{bearing != null ? bearing + "°" : "东"} 5 km</span>
      </div>
    </section>
  );
}
function Inspection({ place }: { place: SelectedLocation }) {
  const { terrain, relief } = useMountain(place, 0);
  const [forecast, set] = useState<ForecastCalculationResult | null>();
  const [layer, select] = useState("地形");
  const href = useAdminHref();
  useEffect(() => {
    const controller = new AbortController();
    const query = buildForecastRequestPayload(place, "72h", "general", {
      timezone: "Asia/Shanghai",
    });
    void requestForecastCalculation(query, {
      signal: controller.signal,
      forceRefresh: true,
      allowStaleFallback: false,
      useSessionStorage: false,
    })
      .then((d) => {
        if (!controller.signal.aborted) set(!d.isMock && d.weatherDataMode === "real" ? d : null);
      })
      .catch(() => {
        if (!controller.signal.aborted) set(null);
      });
    return () => controller.abort();
  }, [place]);
  const point = terrain?.local?.elevationMeters ?? terrain?.grid?.[40],
    summary = forecast?.terrainSummary,
    astro = forecast?.astroSummaries[0]?.elevationMeters;
  const heights = [point, summary?.elevationMeters, astro];
  const valid = heights.filter((h): h is number => h != null);
  const weather = forecast?.professionalHourlyData?.[0];
  const grid = terrain?.grid;
  const sample =
    grid?.length === 10201
      ? Array.from(
          { length: 81 },
          (_, i) => grid[Math.round(Math.floor(i / 9) * 12.5) * 101 + Math.round((i % 9) * 12.5)]!,
        )
      : grid;
  const incomplete = terrain === null || forecast === null;
  const verdict =
    terrain === undefined || forecast === undefined
      ? "正在核对…"
      : valid.length < 3
        ? "资料不完整"
        : Math.max(...valid) !== Math.min(...valid)
          ? "海拔有差异，请核对来源"
          : "三处海拔一致";
  return (
    <>
      <div className="ops-split ops-inspect">
        <section className="ops-map">
          {relief && <img src={relief.url} alt="" width="640" height="640" />}
          <div className="ops-title">
            <h2>机位周边</h2>
            <div className="ops-tabs">
              {["地形", "采样", "风况"].map((name) => (
                <button key={name} aria-pressed={layer === name} onClick={() => select(name)}>
                  {name}
                </button>
              ))}
            </div>
          </div>
          {layer === "采样" && !sample && (
            <div className="ops-cross">{terrain !== undefined ? "网格暂缺" : "正在采样…"}</div>
          )}
          {layer === "采样" && sample && (
            <div className="ops-grid">
              {sample.map((h, i) => (
                <span key={i}>{h}</span>
              ))}
            </div>
          )}
          {layer !== "采样" && (
            <div className="ops-cross">
              {layer === "风况" ? (
                <>
                  {weather?.windDirectionDeg != null && (
                    <span style={{ transform: "rotate(" + weather.windDirectionDeg + "deg)" }}>
                      ↑
                    </span>
                  )}
                  <b>
                    {weather?.windSpeedMs != null
                      ? weather.windSpeedMs.toFixed(1) + " m/s"
                      : "暂无风速"}
                  </b>
                  <small>
                    {weather?.windDirectionDeg != null
                      ? "来向 " + Math.round(weather.windDirectionDeg) + "°"
                      : "风向待确认"}
                  </small>
                </>
              ) : (
                <>
                  <AdminIcon name="target" />
                  <b>{meters(point)}</b>
                </>
              )}
            </div>
          )}
          <div className="ops-map-foot">
            <b>{place.name}</b>
            <span>
              {layer === "风况"
                ? "机位单点预报 · " + (weather ? shanghai(Date.parse(weather.time)) : "暂无时次")
                : layer === "采样"
                  ? terrain?.local
                    ? "显示抽样 · 间隔约 1.25 km"
                    : "格点海拔（米） · 间隔 1.25 km"
                  : "北向上 · 10 km × 10 km 插值图"}
            </span>
          </div>
        </section>
        <section className="ops-card ops-evidence">
          <h2 role="status">{verdict}</h2>
          {[
            ["地形中心", meters(point)],
            ["预报采用", meters(summary?.elevationMeters)],
            ["天文采用", meters(astro)],
            ["网格样本", grid ? grid.length + " 个" : "—"],
            ...(terrain?.local
              ? [
                  ["5 km 有效点", String(terrain.local.validSamples)],
                  ["有效方位", terrain.local.validRays + "/360"],
                  ["百米高差", meters(terrain.local.nearRelief)],
                ]
              : []),
            [
              "有效云层时次",
              terrain?.columns.length
                ? terrain.columns.filter((c) => c.state !== "missing").length +
                  " / " +
                  terrain.columns.length
                : "暂缺",
            ],
          ].map(([label, value]) => (
            <div key={label} className="ops-row">
              <span>{label}</span>
              <b>{value}</b>
            </div>
          ))}
          <p className="ops-meta">
            {terrain?.local
              ? "本地 GLO-30 · " + terrain.local.datasetVersion + "。"
              : terrain && "网格来源为 Open-Meteo / Copernicus GLO-90。"}
            {summary &&
              "预报海拔来源为 " +
                (summary.regionalEvidence?.datasetName || summary.dataSourceLabelZh) +
                "。"}
          </p>
          {forecast?.weatherDataFreshness === "stale" && (
            <p role="status">预报来自旧缓存，风况可能已变化。</p>
          )}
          {terrain && !terrain.columns.some((c) => c.state !== "missing") && (
            <p role="status">云层资料暂缺，仍可核对地形海拔。</p>
          )}
          {incomplete && (
            <p role="alert">
              {terrain === null ? "地形采样不可用。" : ""}
              {forecast === null ? "未取得真实预报。" : ""}请重试或
              <Link href={href("/admin/monitor")}>检查服务记录</Link>。
            </p>
          )}
        </section>
        {terrain?.profile && (
          <ElevationPlot points={terrain.profile} bearing={terrain.local?.valleyBearing} />
        )}
      </div>
    </>
  );
}

export function AdminTerrain() {
  const preview = useAdminPreview();
  const [inspection, set] = useState<{ place: SelectedLocation; id: number }>();
  function diagnose(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (preview) return;
    const data = new FormData(event.currentTarget);
    const latitudeWgs84 = Number(data.get("latitude")),
      longitudeWgs84 = Number(data.get("longitude"));
    const location = selectedLocationFromBrowserGeolocation({ latitudeWgs84, longitudeWgs84 });
    const name = latitudeWgs84.toFixed(5) + "°, " + longitudeWgs84.toFixed(5) + "°";
    set((previous) => ({
      id: (previous?.id ?? 0) + 1,
      place: {
        ...location,
        name,
        displayName: name,
        source: "manual",
        originalSource: "manual",
        coordinateSource: "手动 WGS84 坐标",
      },
    }));
  }
  return (
    <div className="ops-stack">
      <section className="ops-card">
        <form className="ops-coordinates" onSubmit={diagnose}>
          <label>
            WGS84 纬度
            <input
              type="number"
              inputMode="decimal"
              step="any"
              autoComplete="off"
              min="-85"
              max="85"
              required
              name="latitude"
              placeholder="例如 30.251…"
            />
          </label>
          <label>
            WGS84 经度
            <input
              type="number"
              inputMode="decimal"
              step="any"
              autoComplete="off"
              min="-180"
              max="180"
              required
              name="longitude"
              placeholder="例如 102.137…"
            />
          </label>
          <button disabled={preview} type="submit">
            <AdminIcon name="target" />
            诊断机位
          </button>
        </form>
        <p className="ops-meta">
          {preview
            ? "只读预览不发起真实查询。"
            : "使用与前台相同的地形剖面和 72 小时预报接口，诊断请求计入接口统计。"}
        </p>
      </section>
      {inspection ? (
        <Inspection key={inspection.id} place={inspection.place} />
      ) : (
        <section className="ops-map ops-empty-map">
          <AdminIcon name="mountain" />
          <h2>查看机位周边 5 公里地形</h2>
          <p>输入任意机位的坐标，核对地形、预报与天文海拔。</p>
        </section>
      )}
    </div>
  );
}
