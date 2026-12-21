"use client";
import { useState } from "react";
import type {
  ForecastCalculationResult as Forecast,
  ProfessionalHourlyDataPoint as Hour,
} from "@photo-weather/shared";
import { localTime } from "./free-weather-data";
import { HourRail, Metrics, metric, percent, ticks, trace } from "./field-timeline";

const ridges = [
  [98, 89, 95, 86, 93, 108, 99, 103, 112, 106, 115, 120, 114, 103, 109, 106, 97],
  [110, 120, 115, 122, 117, 121, 132, 123, 137, 139, 133, 123, 122, 118, 121, 107, 105],
  [152, 142, 154, 147, 151, 158, 164, 170, 154, 148, 134, 129, 116, 128, 146, 137, 142],
  [155, 169, 171, 163, 178, 165, 172, 184, 179, 170, 162, 168, 157, 162, 170, 161, 156],
  [180, 178, 183, 192, 186, 182, 193, 181, 188, 193, 191, 179, 181, 172, 186, 182, 179],
].map(
  (a, j) =>
    "M0 210 " +
    Array.from({ length: 400 }, (_, x) => {
      const pos = x / 25,
        i = Math.floor(pos),
        t = pos - i;
      const jitter = Math.sin(x * 0.29 + j) * 1.2 + Math.sin(x * 0.53) + Math.cos(x * 3.51) * 0.7;
      return "L" + x + " " + Math.round(a[i]! * (1 - t) + a[i + 1]! * t + jitter);
    }).join(" ") +
    " L400 210Z",
);

function Panorama({ night, cloud }: { night: boolean; cloud: number | null }) {
  const colors = night
    ? ["#4e6184", "#364966", "#22314e", "#122039", "#081328"]
    : ["#92b6bf", "#729cb1", "#3a6a86", "#204866", "#0d253d"];
  return (
    <svg
      className="field-art"
      viewBox="0 0 400 210"
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="w-sky" x2="0" y2="1">
          {(night ? ["#0a2449", "#556892", "#f6bcaa"] : ["#186197", "#8dcce7", "#fff5d2"]).map(
            (v, i) => (
              <stop key={v} offset={i * 0.34} stopColor={v} />
            ),
          )}
        </linearGradient>
        <radialGradient id="w-light">
          <stop stopColor={night ? "#b4d2ff" : "#fff3b9"} />
          <stop offset="1" stopOpacity="0" stopColor={night ? "#b4d2ff" : "#ffeead"} />
        </radialGradient>
        <linearGradient id="w-mist" x2="0" y2="1">
          <stop stopColor="#f9ffff" stopOpacity="0" />
          <stop offset="1" stopColor="#dcfafc" stopOpacity=".5" />
        </linearGradient>
      </defs>
      <rect width="400" height="210" fill="url(#w-sky)" />
      {night ? (
        Array.from({ length: 90 }, (_, i) => (
          <circle
            key={i}
            cx={(i * 137) % 400}
            cy={(i * i * 13) % 101}
            r={0.35 + (i % 4) * 0.15}
            fill="#fff"
            opacity={0.9 - (cloud ?? 0) * 0.008}
          />
        ))
      ) : (
        <circle cx="222" cy="59" r="17" fill="#fff6c9" />
      )}
      <circle cx="222" cy="59" r="88" fill="url(#w-light)" opacity={night ? 0.15 : 1} />
      <g opacity={0.12 + (cloud ?? 0) * 0.006}>
        {[0, 1, 2, 3, 4].map((i) => (
          <path
            key={i}
            d={ridges[i]}
            transform={`translate(${i % 2 ? -100 : 40} ${i * 12 - 18}) scale(1.2 .24)`}
            fill="url(#w-mist)"
          />
        ))}
      </g>
      {ridges.map((d, i) => (
        <path key={i} d={d} fill={colors[i]} />
      ))}
      <path d="M295 119h10l-2-3v-4l4-1-5-2-2-5-2 5-5 2 4 1v4z" fill={colors[2]} />
    </svg>
  );
}
const layers = ["cloudHighPercent", "cloudMidPercent", "cloudLowPercent"] as const;
export function WeatherPanel({
  rows,
  result,
  date,
  index,
  select,
}: {
  rows: readonly Hour[];
  result: Forecast;
  date: string;
  index: number;
  select: (i: number) => void;
}) {
  const [wind, switchMode] = useState(false);
  const row = rows[index];
  if (!row) return null;
  const tz = result.calendarBasis.timezone,
    astro = result.astroSummaries.find((d) => d.date === date);
  const now = Date.parse(row.time),
    sunrise = astro?.sunrise,
    sunset = astro?.sunset;
  const night = Boolean(
    (sunrise && now < Date.parse(sunrise)) || (sunset && now > Date.parse(sunset)),
  );
  const temp = rows.map((r) => r.displayedTemperatureC).filter((v): v is number => v != null);
  const values = rows.map((r) => (wind ? r.windSpeedMs : r.displayedTemperatureC));
  const valid = values.filter((v): v is number => v != null);
  const lo = Math.min(...valid),
    hi = Math.max(...valid);
  const y = (v: number) => (hi === lo ? 50 : 83 - (65 * (v - lo)) / (hi - lo));
  const path = trace(values, y),
    x = percent(index, rows.length);
  const bands = rows.length,
    step = 100 / bands;
  const label = localTime(row.time, tz);
  return (
    <section className="weather-field" aria-label="逐小时天气图">
      <div className="weather-scene">
        <div className="field-hero">
          <Panorama night={night} cloud={row.cloudTotalPercent} />
          <div>
            <strong>{metric(row.displayedTemperatureC, "°")}</strong>
            {label} · {row.weatherText || "天气缺测"}
          </div>
          <button type="button" onClick={() => switchMode(!wind)}>
            看{wind ? "气温" : "风速"}曲线
          </button>
          <div>
            时段温度
            <b>
              {temp.length
                ? metric(Math.min(...temp), "°") + " – " + metric(Math.max(...temp), "°")
                : "—"}
            </b>
          </div>
          <div>
            日出 / 日落
            <b>
              {localTime(sunrise, tz)} / {localTime(sunset, tz)}
            </b>
          </div>
        </div>
        <HourRail rows={rows} index={index} select={select} tz={tz} label="天气" />
      </div>
      <div className="field-block">
        <div className="field-title">
          <h2>逐小时天气</h2>
          <span>
            {label} · {wind ? "m/s" : "°C"}
          </span>
        </div>
        <div className="field-plot weather-plot">
          <div>
            {wind ? "风速" : "气温"}
            <b>{metric(values[index], wind ? "" : "°", 1)}</b>
          </div>
          <div className="field-curve" style={{ marginInline: step / 2 + "%" }}>
            <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
              <defs>
                <linearGradient id="temp-fill" x2="0" y2="1">
                  <stop stopColor="currentColor" stopOpacity=".24" />
                  <stop offset="1" stopColor="currentColor" stopOpacity="0" />
                </linearGradient>
              </defs>
              {valid.length === rows.length && (
                <path d={path + "L100 100H0Z"} fill="url(#temp-fill)" />
              )}
              <path
                d={path}
                fill="none"
                vectorEffect="non-scaling-stroke"
                stroke="currentColor"
                strokeWidth="2"
              />
            </svg>
            {values.map((v, i) =>
              v != null && (i === index || (values[i - 1] == null && values[i + 1] == null)) ? (
                <i key={i} style={{ left: percent(i, bands) + "%", top: y(v) + "%" }} />
              ) : null,
            )}
          </div>
          {layers.map((k, i) => (
            <div className="field-band" key={k}>
              <span>{["高云", "中云", "低云"][i]}</span>
              <div>
                {rows.map((r) => (
                  <i
                    key={r.time}
                    className={r[k] == null ? "gap" : ""}
                    style={{ opacity: r[k] == null ? 1 : 0.09 + (0.91 * r[k]!) / 100 }}
                  />
                ))}
              </div>
            </div>
          ))}
          <div>
            降水率<b>{metric(row.precipitationProbabilityPercent, "%")}</b>
          </div>
          <div className="field-bars">
            {rows.map((r) => (
              <i
                key={r.time}
                className={r.precipitationProbabilityPercent == null ? "gap" : ""}
                style={{ height: (r.precipitationProbabilityPercent ?? 100) + "%" }}
              />
            ))}
          </div>
          <div
            className="field-axis"
            style={{ marginInline: `calc((100% - 55px) / ${2 * bands})` }}
          >
            <i style={{ left: x + "%" }} />
            {ticks(bands).map((i) => (
              <span key={i} style={{ left: percent(i, bands) + "%" }}>
                {localTime(rows[i]!.time, tz).slice(0, 2)}时
              </span>
            ))}
            <input
              type="range"
              aria-label="选择天气时次"
              min="0"
              max={Math.max(1, bands - 1)}
              disabled={bands === 1}
              value={index}
              aria-valuetext={label}
              onChange={(e) => select(+e.target.value)}
            />
          </div>
        </div>
        <Metrics
          items={[
            [
              wind ? "气温" : "风速",
              wind
                ? metric(row.displayedTemperatureC, "°C", 1)
                : metric(row.windSpeedMs, " m/s", 1),
            ],
            [
              "能见度",
              metric(row.visibilityMeters == null ? null : row.visibilityMeters / 1000, " km", 1),
            ],
            ["低云", metric(row.cloudLowPercent, "%")],
          ]}
        />
        <p className="field-note">
          高云 {metric(row.cloudHighPercent, "%")} · 中云 {metric(row.cloudMidPercent, "%")} ·
          相对湿度 {metric(row.relativeHumidityPercent, "%")}
        </p>
        {wind && (
          <p className="field-note">
            风况来源 {row.windSource ?? "—"} · 阵风 {metric(row.windGustMs, " m/s", 1)}
            {row.windConflict
              ? " · " + (row.windConflictReasons?.join("，") || "风况数据有分歧，请复核。")
              : ""}
          </p>
        )}
        <small>云量越高颜色越深，斜纹为缺测。山景为示意。</small>
      </div>
    </section>
  );
}
