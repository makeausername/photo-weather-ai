"use client";
import { useId, useMemo, useRef } from "react";
import { createPhotoDay } from "@photo-weather/astro";
import type { Studio } from "./map-studio";
import { bearing, ridgeAt, ridgePaths, projectSky, type Direction } from "./map-geometry";
import { localTime } from "./free-weather-data";
import { metric } from "./field-timeline";

const subjects = ["sun", "moon"] as const;
function heading(az: number) {
  return ["北", "东北", "东", "东南", "南", "西南", "西", "西北"][Math.round(bearing(az) / 45) % 8];
}
function limit(angle: number) {
  return Math.max(-85, Math.min(85, angle));
}
export function PhotoFinder({ studio }: { studio: Studio }) {
  const { result, date, location, mountain, rows, index, moment, saveMoment } = studio;
  const id = useId(),
    tz = result.calendarBasis.timezone;
  const local = mountain.terrain?.local,
    horizon = local?.horizon;
  const elevationMeters =
    local?.elevationMeters ??
    (!result.terrainSummary.isMock
      ? result.terrainSummary.elevationMeters
      : location.elevationMeters);
  const day = useMemo(
    () => createPhotoDay({ ...location, elevationMeters, date, timezone: tz }),
    [location, elevationMeters, date, tz],
  );
  const astro = result.astroSummaries.find((a) => a.date === date);
  const { instant, mm = 35, grid = true, center, target = "sun" } = moment ?? {};
  const rowTime = Date.parse(rows[index]?.time ?? "");
  const time =
    instant ?? (rowTime >= day.start && rowTime < day.end ? rowTime : day.start + 12 * 3600000);
  const clock = localTime(new Date(time).toISOString(), tz);
  const sky = useMemo(() => day.at(time), [time, day]);
  const set = (center?: Direction) => saveMoment({ center });
  const track = (target: "sun" | "moon") => saveMoment({ target });
  const aim = center ?? {
    azimuth: sky[target].azimuth,
    altitude: Math.max(-4, limit(sky[target].altitude)),
  };
  const drag = useRef<
    { x: number; y: number; aim: Direction; scale: number; id: number } | undefined
  >(undefined);
  const paths = ridgePaths(horizon, aim, mm);
  const elevation = sky.sun.altitude;
  const colors =
    elevation < -12
      ? ["#071321", "#304662"]
      : elevation < -5
        ? ["#172745", "#aa7980"]
        : elevation < 9
          ? ["#534866", "#ed9461"]
          : ["#296a95", "#c6dddf"];
  function go(ms: number) {
    if (ms < day.start || ms >= day.end || !Number.isFinite(ms)) return;

    const hour = rows.findIndex(
      (r) => ms >= Date.parse(r.time) && ms < Date.parse(r.time) + 3600000,
    );
    saveMoment({ instant: ms, hour: rows[hour]?.time });
  }
  const event = (name: string, value?: string | null) => {
    const ms = Date.parse(value ?? "");
    return ms >= day.start && ms < day.end ? (
      <button
        type="button"
        onClick={() => {
          go(ms);
          track("sun");
          set(undefined);
        }}
      >
        {name} {localTime(value!, tz)}
      </button>
    ) : null;
  };
  return (
    <section className="atlas-lens" aria-label="摄影取景辅助">
      <div
        className="atlas-frame"
        tabIndex={0}
        role="group"
        aria-label="拖动取景，方向键微调"
        onPointerDown={(e) => {
          if (!e.isPrimary || e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = {
            x: e.clientX,
            y: e.clientY,
            aim,
            id: e.pointerId,
            scale: 36 / (mm * e.currentTarget.clientWidth),
          };
        }}
        onLostPointerCapture={() => {
          drag.current = undefined;
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d || d.id !== e.pointerId) return;
          const angle = (delta: number) => (Math.atan(delta * d.scale) * 180) / Math.PI;
          set({
            azimuth: bearing(d.aim.azimuth - angle(e.clientX - d.x)),
            altitude: limit(d.aim.altitude + angle(e.clientY - d.y)),
          });
        }}
        onKeyDown={(e) => {
          if (!["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp"].includes(e.key)) return;
          e.preventDefault();
          set({
            azimuth: bearing(
              aim.azimuth + (e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0),
            ),
            altitude: limit(
              aim.altitude + (e.key === "ArrowUp" ? 1 : e.key === "ArrowDown" ? -1 : 0),
            ),
          });
        }}
      >
        <svg viewBox="0 0 360 240" aria-hidden="true">
          <defs>
            <linearGradient id={id} x1="0%" y1="0%" x2="0%" y2="100%">
              <stop stopColor={colors[0]} />
              <stop offset="1" stopColor={colors[1]} />
            </linearGradient>
            <radialGradient id={id + "sun"}>
              <stop stopColor="#fff1b0" stopOpacity=".85" />
              <stop offset="1" stopColor="#ffc063" stopOpacity="0" />
            </radialGradient>
          </defs>
          <rect width="360" height="240" fill={"url(#" + id + ")"} />
          {subjects.map((k) => {
            const body = sky[k],
              p = projectSky(body, aim, mm);
            if (!p || (body.altitude < 0 && ridgeAt(horizon, body.azimuth) == null)) return null;
            return (
              <g key={k} transform={"translate(" + p.x + "," + p.y + ")"}>
                {k === "sun" && <circle r="78" fill={"url(#" + id + "sun)"} />}
                <circle r={mm * 0.046} fill={k === "sun" ? "#fffbdc" : "#edf6ff"} />
                <circle r="9" stroke="white" fill="none" strokeDasharray="2 3" />
                <text x="13" y="4" fill="white" fontSize="11">
                  {k === "sun" ? "日" : "月"}
                </text>
              </g>
            );
          })}
          {paths.map((d, i) => (
            <path key={i} d={d} fill="#142a30" stroke="#293e43" strokeWidth="1" />
          ))}
          {grid && (
            <path d="M120 0V240M240 0V240M0 80H360M0 160H360" stroke="#ffffff65" strokeWidth=".7" />
          )}
          <path stroke="white" d="M174 120h12M180 114v12" />
        </svg>
        <div>
          <b>
            {heading(aim.azimuth)} {metric(aim.azimuth, "°", 1)}
          </b>{" "}
          仰角 {metric(aim.altitude, "°", 1)}
        </div>
        <span>
          {center ? "手动构图" : "跟随" + (target === "sun" ? "太阳" : "月亮")} · 拖动调整
        </span>
      </div>
      <div className="atlas-tools">
        {[24, 35, 50].map((f) => (
          <button
            type="button"
            key={f}
            aria-pressed={mm === f}
            onClick={() => saveMoment({ mm: f })}
          >
            {f} mm
          </button>
        ))}
        <button type="button" aria-pressed={grid} onClick={() => saveMoment({ grid: !grid })}>
          三分线
        </button>
      </div>
      <div className="atlas-bodies">
        {subjects.map((k) => {
          const body = sky[k],
            ridge = ridgeAt(horizon, body.azimuth);
          return (
            <button
              type="button"
              key={k}
              aria-pressed={!center && target === k}
              onClick={() => {
                set(undefined);
                track(k);
              }}
            >
              <b>
                {k === "sun" ? "太阳" : "月亮"} · {heading(body.azimuth)}{" "}
                {metric(body.azimuth, "°", 1)}
              </b>
              <span>高度 {metric(body.altitude, "°", 1)}</span>
              <small>
                {ridge == null ? "遮挡未知" : body.altitude > ridge ? "高于山脊" : "地形遮挡"} ·{" "}
                {metric(ridge, "°", 1)}
              </small>
            </button>
          );
        })}
      </div>
      <div className="atlas-moments">
        <strong>{clock}</strong>
        {event("日出", astro?.sunrise)}
        {event("日落", astro?.sunset)}
      </div>
      <input
        aria-label="取景时间"
        type="range"
        min={day.start}
        max={day.end - 60000}
        value={Math.floor(time / 60000) * 60000}
        step={60000}
        aria-valuetext={clock}
        onChange={(e) => go(+e.target.value)}
      />
      <p>全画幅等效 · 真北方位 · 当地时间。天空为示意，按日月中心判断遮挡，未计云雾和建筑。</p>
      <p>
        {horizon
          ? "DEM 地平线 " + local?.validRays + "/360 方位，缺测处留空。"
          : mountain.terrain === undefined
            ? "正在读取机位地形…"
            : "缺少机位地平线，无法判断遮挡。"}
        {!horizon && mountain.terrain !== undefined && (
          <button type="button" onClick={mountain.retry}>
            重试地形
          </button>
        )}
      </p>
    </section>
  );
}
