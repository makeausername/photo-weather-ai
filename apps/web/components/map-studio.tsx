"use client";
import { useEffect, useRef, useState } from "react";
import type { ComponentProps } from "react";
import { HourRail, metric } from "./field-timeline";
import type { MapMoment } from "./finder-state";
import type { MountainPanel } from "./mountain-panel";
import type { SelectedLocation } from "./selected-location";
import { localTime } from "./free-weather-data";
import { layers, type Layer } from "./map-geometry";
import type { MapField } from "@photo-weather/shared";
import "./map-studio.css";

export type Studio = ComponentProps<typeof MountainPanel> & {
  location: SelectedLocation;
  cloud: boolean;
  title?: string;
  address?: string;
  moment?: MapMoment;
  saveMoment: (patch: MapMoment) => void;
};
const modes = [
  ["ridge", "山境", "M2 19L10 5L14 12L17 8L23 19ZM7 11L10 13L12 9"],
  ["field", "风场", "M2 8H14a3 3 0 1 0-3-3M4 12H19a3 3 0 1 0-3-3M2 16H12a3 3 0 1 1-3 3"],
  ["lens", "取景", "M3 9V4H9M15 4H21V9M21 15V20H15M9 20H3V15M16 12a4 4 0 1 1-8 0a4 4 0 1 1 8 0"],
] as const;
export type Mode = (typeof modes)[number][0];
export function StudioTabs({ mode, choose }: { mode: Mode; choose: (v: Mode) => void }) {
  return (
    <div className="atlas-tabs" role="group" aria-label="地图工作模式">
      {modes.map(([k, label, path]) => (
        <button key={k} type="button" aria-pressed={k === mode} onClick={() => choose(k)}>
          <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
            <path
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinejoin="round"
              strokeLinecap="round"
              fill="none"
              d={path}
            />
          </svg>
          {label}
        </button>
      ))}
    </div>
  );
}

export function FieldLegend({
  layer,
  choose,
  data,
  ready,
  retry,
  tz,
}: {
  layer: Layer;
  choose: (k: Layer) => void;
  data?: MapField | null;
  ready: boolean;
  retry: () => void;
  tz: string;
}) {
  const l = layers[layer];
  return (
    <div className="atlas-legend">
      <div className="atlas-tools">
        {(["speed", "low", "temperature"] as const).map((k) => (
          <button key={k} type="button" aria-pressed={layer === k} onClick={() => choose(k)}>
            {layers[k].label}
          </button>
        ))}
      </div>
      {ready && data ? (
        <>
          <div className="atlas-ramp">
            {l.min} {l.unit}
            <i style={{ background: "linear-gradient(to right," + l.colors.join(",") + ")" }} />
            {l.max} {l.unit}
          </div>
          <p>
            Open-Meteo · 3×3 插值 · {localTime(new Date(data.fetchedAt).toISOString(), tz)} 获取
          </p>
          <p>箭头指向空气流动方向，图层仅覆盖机位周边。</p>
        </>
      ) : (
        <p role="status">
          {data === null ? "区域预报暂不可用" : data ? "该时段无图层数据" : "采样机位周边气象…"}
          {data === null && (
            <button type="button" onClick={retry}>
              重试图层
            </button>
          )}
        </p>
      )}
    </div>
  );
}

function Rail({ studio, field }: { studio: Studio; field: boolean }) {
  const { rows, result, date, index, select, cloud } = studio;
  const best = cloud
    ? result.cloudSeaAnalysis.dailyCloudSea.find((d) => d.date === date)?.bestWindow
    : undefined;
  const first = Date.parse(rows[0]?.time ?? ""),
    duration = Date.parse(rows.at(-1)?.time ?? "") - first;
  const position = (time: string) =>
    Math.max(0, Math.min(100, ((Date.parse(time) - first) * 100) / duration));
  return (
    <HourRail
      label={field ? "风场" : cloud ? "云海" : "晚霞"}
      rows={rows}
      index={index}
      select={select}
      tz={result.calendarBasis.timezone}
      focusRange={
        best && duration > 0 ? [position(best.startTime), position(best.endTime)] : undefined
      }
    />
  );
}

export function StationSheet({
  studio,
  score,
  field,
}: {
  studio: Studio;
  score?: number;
  field: boolean;
}) {
  const { result, mountain, location, rows, index, cloud, date } = studio;
  const local = mountain.terrain?.local;
  const row = rows[index],
    tz = result.calendarBasis.timezone;
  const [level, settle] = useState(1);
  const sheet = useRef<HTMLElement>(null);
  useEffect(() => {
    if (level === 2 && window.matchMedia("(max-width: 720px)").matches)
      sheet.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [level]);
  const start = useRef<number | null>(null),
    moved = useRef(false);
  const astro = result.astroSummaries.find((a) => a.date === date);
  const elevation =
    local?.elevationMeters ??
    (!result.terrainSummary.isMock
      ? result.terrainSummary.elevationMeters
      : location.elevationMeters);
  const snap = (v: number) => settle(Math.min(2, Math.max(0, v)));
  return (
    <section ref={sheet} className="atlas-sheet" data-stop={level} aria-label="机位预报">
      <button
        type="button"
        aria-label="调整机位面板高度"
        aria-expanded={level > 0}
        className="atlas-handle"
        onPointerDown={(e) => {
          if (e.button !== 0 || !e.isPrimary) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          start.current = e.clientY;
          moved.current = false;
        }}
        onPointerMove={(e) => {
          if (start.current == null || !e.isPrimary) return;
          const dy = e.clientY - start.current;
          if (Math.abs(dy) > 5) moved.current = true;
          if (moved.current)
            e.currentTarget.parentElement!.style.transform =
              "translateY(" +
              Math.max(level === 2 ? -6 : -65, Math.min(level === 0 ? 6 : 65, dy)) +
              "px)";
        }}
        onPointerUp={(e) => {
          if (start.current != null && e.isPrimary && Math.abs(e.clientY - start.current) > 22)
            snap(level + (e.clientY < start.current ? 1 : -1));
        }}
        onLostPointerCapture={(e) => {
          start.current = null;
          e.currentTarget.parentElement!.style.transform = "";
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault();
            snap(level + (e.key === "ArrowUp" ? 1 : -1));
          }
        }}
        onClick={(e) => {
          if (!e.detail || !moved.current) snap(level === 2 ? 0 : level + 1);
        }}
      >
        <span className="atlas-station">
          <b>{studio.title ?? location.name}</b>
          <small>
            {location.latitudeWgs84.toFixed(5)}° · {location.longitudeWgs84.toFixed(5)}°
          </small>
        </span>
        <span className="atlas-score">
          {cloud ? "云海" : "晚霞"}
          <small>当日</small>
        </span>
        <strong
          style={{ background: "conic-gradient(var(--atlas-ink) " + (score ?? 0) + "%,#dfe3d9 0)" }}
        >
          <span>{metric(score, "")}</span>
        </strong>
      </button>
      {level > 0 && (
        <>
          <div className="atlas-values">
            <div>
              机位预报<b>{localTime(row?.time, tz)}</b>
            </div>
            <div>
              低云<b>{metric(row?.cloudLowPercent, "%")}</b>
            </div>
            <div>
              风速<b>{metric(row?.windSpeedMs, " m/s", 1)}</b>
            </div>
            <div>
              气温<b>{metric(row?.displayedTemperatureC, "°C", 1)}</b>
            </div>
          </div>
          <Rail studio={studio} field={field} />
          <p className="atlas-context">
            <span className="atlas-site-pair">
              <span>
                机位 <b>{studio.context.landform}</b>
              </span>
              <span>
                主体 <b>{studio.context.label}</b> ·{" "}
                {location.dataStatus === "verified"
                  ? "已核验"
                  : location.sceneLocked
                    ? "已选"
                    : "参考"}
              </span>
            </span>
            {studio.context.tip}
          </p>
          {row?.windConflict && (
            <p className="atlas-wind-note">
              <b>风况提示</b>{" "}
              {row.windConflictReasons?.join("，") || "来源有分歧，请复核风速和阵风。"}
            </p>
          )}
          {level === 2 && (
            <div className="atlas-extra">
              {studio.address && <span className="atlas-address">附近参考 · {studio.address}</span>}
              <span>
                {local ? "DEM 高程" : "参考海拔"} <b>{metric(elevation, " m")}</b>
              </span>
              <span>
                来风方位 <b>{metric(row?.windDirectionDeg, "°")}</b>
              </span>
              <span>
                阵风 <b>{metric(row?.windGustMs, " m/s", 1)}</b>
              </span>
              <span>
                能见度{" "}
                <b>
                  {metric(
                    row?.visibilityMeters == null ? null : row.visibilityMeters / 1000,
                    " km",
                    1,
                  )}
                </b>
              </span>
              <span className="atlas-model">
                风况来源 <b>{row?.windSource ?? "未标注"}</b>
              </span>
              <span>
                日出 <b>{localTime(astro?.sunrise ?? undefined, tz)}</b>
              </span>
              <span>
                日落 <b>{localTime(astro?.sunset ?? undefined, tz)}</b>
              </span>
            </div>
          )}
        </>
      )}
    </section>
  );
}
