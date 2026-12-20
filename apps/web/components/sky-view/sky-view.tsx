"use client";
import { useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { getMoonPhaseNameZh } from "@photo-weather/astro";
import type {
  ForecastCalculationResult,
  ProfessionalHourlyDataPoint as Hour,
} from "@photo-weather/shared";
import { WeatherGlyph } from "../weather-glyph";
import type { SelectedLocation } from "../selected-location";
import {
  hoursForDate,
  localTime,
  nightTime,
  formatWeatherNumber as num,
} from "../free-weather-data";
import { loadCatalog, type Catalog } from "./catalog";
import { createRenderer, cameraScale, direction, type Camera } from "./renderer";
import {
  createNightSky,
  nightBounds,
  startTime,
  nearestHour,
  skyConditions,
  minute,
  type Night,
} from "./night";
import { localWindow, scoreAvailable } from "../free-weather-data";
import { metric, Metrics, trace, ticks, percent } from "../field-timeline";
import "./sky.css";

interface Props {
  location: SelectedLocation;
  result: ForecastCalculationResult | null;
  date: string;
  timezone: string;
  jump?: { time: string };
  onHour: (time: string | undefined) => void;
}
const empty: readonly Hour[] = [];
const layers = {
  names: "恒星名称",
  lines: "星座连线",
  path: "银心轨迹",
  ridge: "示意山景",
  rule: "方位刻度",
} as const;

function time(ms: number, tz: string) {
  return localTime(new Date(ms).toISOString(), tz);
}
function timeline(night: Night, rows: readonly Hour[], tz: string) {
  const { from, to, polarDay } = nightBounds(night);
  const span = Math.max(5 * minute, to - from);
  // Use local clock hours; include the next date on a midnight crossing.
  const ticks = night.track
    .filter(({ ms }) => ms >= from && ms <= to && time(ms, tz).endsWith(":00"))
    .map(({ ms }) => ({ ms, label: time(ms, tz).slice(0, 2) + "时" }));
  const bars = Array.from(
    { length: 72 },
    (_, i) => nearestHour(rows, from + (span * (i + 0.5)) / 72)?.cloudTotalPercent,
  );
  return {
    from,
    span,
    polarDay,
    ticks,
    bars,
    track: night.track.filter((v) => v.ms >= from && v.ms <= to),
  };
}
function defaultCamera(night: Night, ms: number): Camera {
  const { center } = night.at(ms);
  // Keep the horizon visible and look away from the core when it has set.
  return {
    az: center.altitude >= 0 ? center.azimuth - 11 : center.azimuth + 155,
    alt: center.altitude >= 0 ? Math.min(68, Math.max(18, center.altitude - 7)) : 21,
    names: true,
    path: true,
    lines: false,
    ridge: true,
    rule: true,
    follow: false,
    lens: 0,
    portrait: false,
  };
}
export default function SkyView(props: Props) {
  const { date, location, timezone, result, jump } = props;
  const [custom, setCustom] = useState("");
  const selected = custom || date;
  const elevationMeters =
    result && !result.terrainSummary.isMock
      ? result.terrainSummary.elevationMeters
      : location.elevationMeters;
  const night = useMemo(
    () => createNightSky({ ...location, elevationMeters, date: selected, timezone }),
    [location, selected, timezone, elevationMeters],
  );
  const rows = useMemo(
    () =>
      !custom && result && !result.isMock && result.weatherDataMode === "real"
        ? hoursForDate(result, selected, true)
        : empty,
    [result, selected, custom],
  );
  const day = result?.astroAnalysis.dailyAstro.find((d) => d.date === selected);
  useEffect(() => {
    if (jump) setCustom("");
  }, [jump]);
  return (
    <NightPanel
      key={selected}
      {...props}
      date={selected}
      night={night}
      rows={rows}
      start={startTime(night, day, rows)}
      custom={!!custom}
      choose={(d) => setCustom(d === date ? "" : d)}
    />
  );
}
function NightPanel({
  result,
  location,
  night,
  rows,
  date,
  timezone: tz,
  start,
  custom,
  choose,
  jump,
  onHour,
}: Props & {
  night: Night;
  rows: readonly Hour[];
  start: number;
  custom: boolean;
  choose: (d: string) => void;
}) {
  const [ms, setMs] = useState(start),
    [camera, setCamera] = useState(() => defaultCamera(night, start));
  const [playing, play] = useState(false),
    [weather, enableWeather] = useState(true),
    [red, nightMode] = useState(false);
  const [menu, setMenu] = useState(false),
    [tall, expand] = useState(false),
    [dragging, setDragging] = useState(false);
  const [catalog, setCatalog] = useState<Catalog>(),
    [catError, setCatError] = useState(false),
    [canvasError, setCanvasError] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null),
    renderer = useRef<ReturnType<typeof createRenderer> | null>(null);
  const panel = useRef<HTMLDivElement>(null),
    pointer = useRef<{
      x: number;
      y: number;
      az: number;
      alt: number;
      id: number;
      scale: number;
    } | null>(null);
  const [size, resized] = useState(0);
  const at = useMemo(() => night.at(ms), [night, ms]),
    { center, moon } = at;
  const row = nearestHour(rows, ms);
  const info = skyConditions(row);
  const times = useMemo(() => timeline(night, rows, tz), [night, rows, tz]);
  const { from, span } = times;
  const progress = Math.max(0, Math.min(1, (ms - from) / span));
  const aim =
    camera.follow && center.altitude >= 0
      ? { ...camera, az: center.azimuth, alt: Math.min(79, Math.max(5, center.altitude)) }
      : camera;
  const [stamp, setStamp] = useState(date);
  const setView = (patch: Partial<Camera>) => setCamera({ ...aim, ...patch });
  useEffect(() => {
    let active = true;
    loadCatalog()
      .then((c) => {
        if (active) setCatalog(c);
      })
      .catch(() => {
        if (active) setCatError(true);
      });
    return () => {
      active = false;
    };
  }, []);
  useEffect(() => {
    const node = canvas.current;
    if (!node) return;
    const obs = new ResizeObserver(() => resized((n) => n + 1));
    obs.observe(node);
    return () => obs.disconnect();
  }, []);
  useEffect(() => {
    if (!canvas.current || canvasError) return;
    try {
      const paint = (renderer.current ??= createRenderer(canvas.current));
      paint(
        aim,
        at,
        times.track,
        skyConditions(weather ? row : undefined),
        catalog,
        playing || dragging,
      );
    } catch {
      setCanvasError(true);
    }
  }, [camera, at, times, row, weather, catalog, playing, dragging, size, canvasError]);
  useEffect(() => onHour(custom ? undefined : row?.time), [custom, row?.time, onHour]);
  useEffect(() => {
    if (!jump || custom) return;
    const target = Date.parse(jump.time);
    if (target >= night.start && target < night.end) {
      play(false);
      setMs(target);
      panel.current?.scrollIntoView({ block: "nearest", behavior: "instant" });
    }
  }, [jump, custom, night]);
  useEffect(() => {
    if (!playing) return;
    let id: number,
      last = performance.now(),
      current = ms >= from && ms < from + span ? ms : from;
    const step = (now: number) => {
      if (now - last >= 40) {
        current = Math.min(from + span, current + Math.min(180, now - last) * 1440);
        setMs(current);
        last = now;
      }
      if (current < from + span) id = requestAnimationFrame(step);
      else play(false);
    };
    const stop = () => {
      if (document.hidden) play(false);
    };
    document.addEventListener("visibilitychange", stop);
    id = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(id);
      document.removeEventListener("visibilitychange", stop);
    };
  }, [playing, from, span]);
  useEffect(() => {
    if (!menu) return;
    const dismiss = (e: Event) => {
      if (e.target instanceof Element && !e.target.closest("#zg-layer,.layers")) setMenu(false);
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [menu]);
  // Coalesce high-frequency pointer moves without delaying the last drag sample.
  const dragFrame = useRef<number | null>(null);
  const pendingView = useRef<Partial<Camera> | null>(null);
  useEffect(
    () => () => {
      if (dragFrame.current !== null) cancelAnimationFrame(dragFrame.current);
    },
    [],
  );
  function down(e: PointerEvent<HTMLCanvasElement>) {
    if (pointer.current || !e.isPrimary) return;
    const node = e.currentTarget;
    node.setPointerCapture(e.pointerId);
    const { p, alt } = cameraScale(node.clientWidth, node.clientHeight, aim);
    pointer.current = { x: e.clientX, y: e.clientY, az: aim.az, alt, id: e.pointerId, scale: p };
  }
  function move(e: PointerEvent<HTMLCanvasElement>) {
    const a = pointer.current;
    if (!a || a.id !== e.pointerId) return;
    pendingView.current = {
      az: (a.az + (a.x - e.clientX) / a.scale + 360) % 360,
      alt: Math.max(0, Math.min(80, a.alt + (e.clientY - a.y) / a.scale)),
      follow: false,
    };
    if (dragFrame.current === null)
      dragFrame.current = requestAnimationFrame(() => {
        dragFrame.current = null;
        if (!pendingView.current) return;
        setDragging(!!pointer.current);
        setView(pendingView.current);
        pendingView.current = null;
      });
  }
  const label = nightTime(new Date(ms).toISOString(), date, tz);
  const moonName = getMoonPhaseNameZh(at.phase / 360, at.illumination);
  const inView = ms >= from && ms <= from + span;
  const lens = camera.lens;
  const samples = useMemo(
    () =>
      Array.from({ length: 37 }, (_, i) => {
        const t = from + (span * i) / 36;
        const sample = night.at(t);
        return {
          ms: t,
          alt: sample.center.altitude,
          moon: sample.moon.altitude,
          cloud: nearestHour(rows, t)?.cloudTotalPercent,
        };
      }),
    [night, from, span, rows],
  );
  const recommendation =
    !custom && result && scoreAvailable(result)
      ? result.astroAnalysis.dailyAstro.find((d) => d.date === date)?.recommendedMilkyWayWindow
      : undefined;
  const startPct = recommendation
    ? Math.max(0, ((Date.parse(recommendation.start) - from) * 100) / span)
    : 0;
  const endPct = recommendation
    ? Math.min(100, ((Date.parse(recommendation.end) - from) * 100) / span)
    : 0;
  const hasWindow = endPct > startPct;
  const ribbon = hasWindow ? (
    <i className="night-window" style={{ left: startPct + "%", width: endPct - startPct + "%" }} />
  ) : null;
  return (
    <section
      id="zg-sky"
      className={red ? "red" : ""}
      aria-label="交互式星空模拟"
      ref={panel}
      onKeyDown={(e) => {
        if (e.key === "Escape") setMenu(false);
      }}
    >
      <div className="bar">
        <div className="group">
          <h2>
            <WeatherGlyph name="stars" />
            星空模拟
          </h2>
          <span className="help">
            {moonName} · 月面照明 {num(at.illumination * 100, "%")}
          </span>
        </div>
        <div className="group">
          {custom && (
            <span className="sky-custom" role="status">
              仅模拟天文
            </span>
          )}
          {custom && (
            <button type="button" className="return" onClick={() => choose("")}>
              返回预报夜
            </button>
          )}
          <label className="day">
            <input
              type="date"
              aria-label="星图日期"
              value={stamp}
              min="1900-01-01"
              max="2100-12-31"
              onChange={(e) => {
                const v = e.currentTarget.value;
                setStamp(v);
                if (v && e.currentTarget.validity.valid) choose(v);
              }}
              onBlur={() => setStamp(date)}
            />
          </label>
        </div>
      </div>
      <div className={"stage" + (tall ? " tall" : "")}>
        <canvas
          ref={canvas}
          className="view"
          aria-label={location.name + "星空。拖动或按方向键转动视角"}
          tabIndex={0}
          onPointerDown={down}
          onPointerMove={move}
          onLostPointerCapture={() => {
            pointer.current = null;
            setDragging(false);
          }}
          onKeyDown={(e) => {
            if (!e.key.startsWith("Arrow")) return;
            e.preventDefault();
            setView({
              az: aim.az + (e.key === "ArrowLeft" ? -5 : e.key === "ArrowRight" ? 5 : 0),
              alt: Math.max(
                0,
                Math.min(80, aim.alt + (e.key === "ArrowDown" ? -3 : e.key === "ArrowUp" ? 3 : 0)),
              ),
              follow: false,
            });
          }}
        />
        <div className="loc">
          <div className="group">
            <WeatherGlyph name="pin" />
            <strong>{location.name}</strong>
          </div>
          <small>
            {location.latitudeWgs84.toFixed(3)}° / {location.longitudeWgs84.toFixed(3)}°
          </small>
        </div>
        <div className="instruments">
          <button
            type="button"
            aria-pressed={red}
            onClick={() => nightMode(!red)}
            aria-label="红光夜视模式"
          >
            红光模式
          </button>
          <button
            type="button"
            id="zg-layer"
            aria-label="图层设置"
            aria-expanded={menu}
            onClick={() => setMenu(!menu)}
          >
            <svg viewBox="0 0 24 24">
              <path d="m2 8 10-5 10 5-10 5zM2 12l10 5 10-5M2 16l10 5 10-5" />
            </svg>
            <span className="desktop">图层</span>
          </button>
          <button
            type="button"
            className="expand"
            aria-label={tall ? "收起星图" : "展开星图"}
            aria-pressed={tall}
            onClick={() => expand(!tall)}
          >
            <svg viewBox="0 0 24 24">
              <path d="M4 10V4h6m4 0h6v6m0 4v6h-6m-4 0H4v-6" />
            </svg>
          </button>
        </div>
        <div className="layers" hidden={!menu}>
          {(Object.keys(layers) as (keyof typeof layers)[]).map((k) => (
            <label key={k}>
              {layers[k]}
              <input
                type="checkbox"
                checked={camera[k]}
                onChange={() => setView({ [k]: !camera[k] })}
              />
            </label>
          ))}
        </div>
        <div className="tilt">
          {[1, -1].map((d) => (
            <button
              type="button"
              key={d}
              aria-label={d > 0 ? "抬高视角" : "降低视角"}
              onClick={() =>
                setView({ alt: Math.max(0, Math.min(80, aim.alt + d * 5)), follow: false })
              }
            >
              <svg viewBox="0 0 24 24">
                <path d={d > 0 ? "M5 15l7-7 7 7" : "M5 9l7 7 7-7"} />
              </svg>
            </button>
          ))}
        </div>
        {!lens && (
          <span className="angle">
            {center.altitude < 0
              ? "银心在地平线下"
              : at.sun.altitude > 0
                ? "太阳尚在地平线上方"
                : ""}
          </span>
        )}
        <div className="bottom">
          <div className="read">
            <div className="timewrap">
              <small>{label.includes("次日") ? "次日" : date.slice(5).replace("-", "/")}</small>
              <div id="zg-time">{time(ms, tz)}</div>
            </div>
            <div>
              <small>银心方位</small>
              <b>
                {direction(center.azimuth)} {center.azimuth.toFixed(1)}°
              </b>
            </div>
            <div>
              <small>银心仰角</small>
              <b>{center.altitude.toFixed(1)}°</b>
            </div>
            <div className="desktop">
              <small>月亮</small>
              <b>
                {moon.altitude < 0
                  ? "地平线下"
                  : direction(moon.azimuth) + " " + moon.altitude.toFixed(1) + "°"}
              </b>
            </div>
          </div>
          <button
            type="button"
            id="zg-focus"
            aria-label="定位并跟随银心"
            disabled={center.altitude < 0 && !camera.follow}
            aria-pressed={camera.follow}
            onClick={() => setView({ follow: !camera.follow })}
          >
            <svg viewBox="0 0 24 24">
              <circle cx="12" cy="12" r="8" />
              <circle cx="12" cy="12" r="2.5" />
              <path d="M12 1v4m0 14v4M1 12h4m14 0h4" />
            </svg>
            <span className="desktop">{camera.follow ? "跟随中" : "定位银心"}</span>
          </button>
        </div>
      </div>
      <div className="ctrl">
        <button
          type="button"
          id="zg-play"
          aria-label={playing ? "暂停播放" : "播放整夜星空"}
          onClick={() => play(!playing)}
        >
          <svg viewBox="0 0 24 24">
            <path d={playing ? "M5 4h5v16H5zM14 4h5v16h-5z" : "M6 4L20 12 6 20Z"} />
          </svg>
        </button>
        <div className="track">
          {ribbon}
          <div className="bars" aria-label="逐小时预报云量">
            {times.bars.map((v, i) => (
              <i key={i} style={{ height: v == null ? 0 : 2 + v * 0.17 }} />
            ))}
          </div>
          <div className="rail">
            <div style={{ width: progress * 100 + "%" }} />
          </div>
          <input
            type="range"
            min={0}
            max={span / minute}
            step={5}
            aria-label="星空时间轴"
            aria-valuetext={label}
            value={(progress * span) / minute}
            onChange={(e) => {
              play(false);
              setMs(from + Number(e.target.value) * minute);
            }}
          />
          <div className="ticks">
            {times.ticks.map((tick) => (
              <span key={tick.ms} style={{ left: ((tick.ms - from) * 100) / span + "%" }}>
                {tick.label}
              </span>
            ))}
          </div>
        </div>
      </div>
      <div className="field-block night-graph">
        <div className="field-title">
          <h2>银河拍摄窗口</h2>
          <span>
            {custom
              ? "仅模拟天文"
              : !inView
                ? "日间"
                : hasWindow
                  ? progress * 100 >= startPct && progress * 100 <= endPct
                    ? "处于窗口内"
                    : "窗口外"
                  : time(ms, tz)}
          </span>
        </div>
        <strong className="field-headline">
          {hasWindow
            ? localWindow(recommendation?.start, recommendation?.end, tz)
            : times.polarDay
              ? "极昼 · 无夜间时段"
              : !times.track.some((t) => t.altitude > 0)
                ? "夜间银心未升起"
                : custom
                  ? "仅显示天文轨迹"
                  : "暂无推荐窗口"}
        </strong>
        <div className="field-plot night-plot">
          <div>银心</div>
          <div className="field-curve">
            <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
              <path d="M0 50H100" stroke="var(--line)" vectorEffect="non-scaling-stroke" />
              <path
                d={trace(
                  samples.map((v) => v.alt),
                  (a) => 50 - a * 0.54,
                )}
                stroke="currentColor"
                fill="none"
                vectorEffect="non-scaling-stroke"
                strokeWidth="2"
              />
            </svg>
            {inView && (
              <i style={{ left: progress * 100 + "%", top: 50 - center.altitude * 0.54 + "%" }} />
            )}
          </div>
          <div>云量</div>
          <div className="field-bars">
            {samples.map((v) => (
              <i
                key={v.ms}
                className={v.cloud == null ? "gap" : ""}
                style={{ height: (v.cloud ?? 100) + "%" }}
              />
            ))}
          </div>
          <div>月高</div>
          <div className="field-bars moon-bars">
            {samples.map((v) => (
              <i key={v.ms} style={{ height: (Math.max(0, v.moon) * 100) / 90 + "%" }} />
            ))}
          </div>
          <div className="field-axis">
            {ribbon}
            {inView && <i style={{ left: progress * 100 + "%" }} />}
            {ticks(samples.length).map((i) => (
              <span key={i} style={{ left: percent(i, samples.length) + "%" }}>
                {time(samples[i]!.ms, tz)}
              </span>
            ))}
            <input
              aria-label="选择夜间时刻"
              type="range"
              min={0}
              max={span / minute}
              step={5}
              value={(progress * span) / minute}
              aria-valuetext={label}
              onChange={(e) => {
                play(false);
                setMs(from + Number(e.target.value) * minute);
              }}
            />
          </div>
        </div>
        <Metrics
          items={[
            ["总云量", metric(row?.cloudTotalPercent, "%")],
            ["月面照明", metric(at.illumination * 100, "%")],
            [
              "能见度",
              metric(row?.visibilityMeters == null ? null : row.visibilityMeters / 1000, " km", 1),
            ],
          ]}
        />
        <p className="field-note">
          {moonName} ·{" "}
          {moon.altitude < 0 ? "月亮在地平线下" : "月亮仰角 " + metric(moon.altitude, "°", 1)}
          {row ? " · " + row.weatherText : " · 此时无预报"}
        </p>
        <small>银心曲线中线为地平线，月高仅显示地平线上方。斜纹为缺测。</small>
      </div>
      <div className="tools">
        <div className="group">
          <button
            type="button"
            aria-pressed={weather && info.available}
            disabled={!info.available}
            onClick={() => enableWeather(!weather)}
          >
            <WeatherGlyph name="cloud" />
            天气模拟
          </button>

          <label className={"group" + (lens ? " shot" : "")} id="zg-camera">
            <svg viewBox="0 0 24 24">
              <path d="M3 7h4l2-3h6l2 3h4v13H3z" />
              <circle cx="12" cy="13" r="4" />
            </svg>
            <select
              aria-label="全画幅取景框"
              value={lens}
              onChange={(e) => setView({ lens: Number(e.target.value) })}
            >
              <option value={0}>摄影取景</option>
              {[14, 24, 35, 50].map((x) => (
                <option value={x} key={x}>
                  全画幅 {x} mm
                </option>
              ))}
            </select>
          </label>
          {!!lens && (
            <button
              type="button"
              aria-label="切换横竖构图"
              onClick={() => setView({ portrait: !camera.portrait })}
            >
              {camera.portrait ? "横构图" : "竖构图"}
            </button>
          )}
        </div>
        <div className="weather">
          {row ? (
            <>
              <span>{nightTime(row.time, date, tz)} 预报</span>
              <span>云量 {num(row.cloudTotalPercent, "%")}</span>
              <span>
                能见度{" "}
                {num(row.visibilityMeters == null ? null : row.visibilityMeters / 1000, " km", 1)}
              </span>
              <span>气温 {num(row.displayedTemperatureC, "°C", 1)}</span>
            </>
          ) : (
            <span>该时段暂无天气预报 · 仅显示天文位置</span>
          )}
        </div>
      </div>
      <div className="note">
        <span>
          {custom ? "仅切换星图日期。" : ""}
          {tz === "Asia/Shanghai" ? "北京时间" : tz} ·{" "}
          {times.polarDay
            ? "极昼，全天无日落"
            : !inView
              ? "当前选中白天，播放将回到夜间"
              : "拖动星空调整方向"}{" "}
          ·{" "}
          {weather && info.available
            ? (info.layered ? "分层云量" : "无完整分层") +
              (info.mist == null ? " · 能见度缺测" : "")
            : "未叠加天气"}
        </span>
        <span>
          银河亮度、山景及天气效果为示意 ·{" "}
          <a href="/sky/credits.txt" target="_blank" rel="noreferrer">
            星表及授权
          </a>
        </span>
        {catError && <strong role="alert">星表加载失败，恒星和星座暂不可用</strong>}
        {canvasError && <strong role="alert">当前浏览器无法绘制星图，请查看下方天文数据</strong>}
      </div>
    </section>
  );
}
