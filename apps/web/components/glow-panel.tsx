import Link from "next/link";
import { useEffect, useRef, useMemo, type ReactNode } from "react";
import type { ForecastCalculationResult } from "@photo-weather/shared";
import { formatWeatherNumber as n, localTime } from "./free-weather-data";
import { glowConditions, type Phase } from "./glow-conditions";
import { WeatherGlyph } from "./weather-glyph";

const names = { sunrise: "朝霞", sunset: "晚霞" };
const phases = ["sunrise", "sunset"] as const;

export function GlowPanel({
  result,
  date,
  phase,
  onSelect,
  onFollow,
  controls,
  status,
  report,
  now,
}: {
  result: ForecastCalculationResult;
  date: string;
  phase: Phase;
  onFollow?: () => void;
  onSelect: (day: string, phase: Phase) => void;
  controls: ReactNode;
  status: ReactNode;
  report: string;
  now: number;
}) {
  const days = useMemo(
    () =>
      result.targetDates.map((day) => ({
        date: day,
        sunrise: glowConditions(result, day, "sunrise", now),
        sunset: glowConditions(result, day, "sunset", now),
      })),
    [result, now],
  );
  const activeDay = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const cell = activeDay.current;
    const axis = cell?.parentElement;
    if (cell && axis && axis.scrollWidth > axis.clientWidth) {
      axis.scrollLeft +=
        cell.getBoundingClientRect().left -
        axis.getBoundingClientRect().left -
        (axis.clientWidth - cell.offsetWidth) / 2;
    }
  }, [date, result]);
  const best = days
    .flatMap((day) => phases.map((p) => day[p]))
    .filter((r) => r.availability)
    .sort((a, b) => (b.score ?? 0) - (a.score ?? 0))[0];
  const row = days.find((day) => day.date === date) ?? days[0];
  if (!row) return <p role="status">当前范围没有预报日期，请更换预报范围。</p>;
  const item = row[phase],
    dawn = phase === "sunrise",
    event = dawn ? "日出" : "日落",
    tz = result.calendarBasis.timezone;
  const dateText = date.slice(5).replace("-", "/");
  const cloudy = item.cloud != null && item.cloud >= 70;
  return (
    <>
      <section
        className={"ridge " + (dawn ? "daybreak" : "sundown") + (cloudy ? " overcast" : "")}
        aria-label="朝霞与晚霞预报"
      >
        {controls}
        <div className="ridge-copy" aria-live="polite">
          <div>
            {dateText} · {names[phase]}观赏评分
          </div>
          <div className="ridge-score">
            {n(item.score)}
            <small>/ 100</small>
          </div>
          <h1>{item.verdict}</h1>
        </div>
        <div className="ridge-times">
          <div>
            <span>
              <WeatherGlyph name="clock" />
              {item.ended ? "观测时段" : "建议拍摄时段"}
            </span>
            <b>{item.span}</b>
          </div>
          <div>
            <span>
              <WeatherGlyph name={phase} />
              {event}时间
            </span>
            <b>{localTime(item.event, tz)}</b>
          </div>
          <div className="ridge-angle">
            <span>
              <WeatherGlyph name="pin" />
              {event}方位
            </span>
            <b>{item.direction}</b>
          </div>
        </div>
      </section>
      {status}
      <div className="glow-overview">
        <section className="glow-brief">
          <div className="glow-line">
            <h2>
              {event}方位 · {item.direction}
            </h2>
            <span>可信度 {item.confidence}</span>
          </div>
          <p>{item.reason}</p>
          <div className="glow-facts">
            <div>
              低云<b>{item.low}</b>
            </div>
            <div>
              高云<b>{item.high}</b>
            </div>
            <div>
              能见度<b>{item.visibility} km</b>
            </div>
            <div>
              风速<b>{item.wind} m/s</b>
            </div>
          </div>
          <details className="glow-basis">
            <summary>评分依据</summary>
            <p>评分反映该时段的观赏适宜度，不等于出现霞光的概率。{item.agreement}</p>
            <p>
              云量、能见度和风速取{event}前后 90 分钟内有效小时预报的均值。中云 {item.mid}。—
              表示缺测。
            </p>
            <p>
              天文来源 · {result.astroDataSourceLabelZh}。山景为示意，方位角以真北为
              0°，沿顺时针计量。实际光线还受地形与云层遮挡影响。
            </p>
          </details>
        </section>
        <section className="glow-compare" aria-label="朝晚霞逐日评分">
          <div className="glow-line">
            <h2>朝晚霞对照</h2>
            <Link href={report}>
              全时段报告 <WeatherGlyph name="arrow" />
            </Link>
          </div>
          <div className="glow-picks">
            {days.map((day) => (
              <div
                key={day.date}
                ref={day.date === date ? activeDay : undefined}
                className={day.date === date ? "is-day" : ""}
              >
                <b>{day.date.slice(5).replace("-", "/")}</b>
                {phases.map((p) => (
                  <button
                    type="button"
                    key={p}
                    aria-label={
                      day.date +
                      names[p] +
                      (day[p].ended
                        ? "已过"
                        : day[p].score == null
                          ? "资料不足"
                          : day[p].score + "分")
                    }
                    data-best={day[p] === best || undefined}
                    aria-pressed={day.date === date && p === phase}
                    onClick={() => onSelect(day.date, p)}
                  >
                    <span>{names[p]}</span>
                    {day[p].ended ? "已过" : n(day[p].score)}
                  </button>
                ))}
              </div>
            ))}
          </div>
          {best && (
            <div className="glow-best">
              <button type="button" onClick={() => onSelect(best.date, best.phase)}>
                最高分 · {best.date.slice(5).replace("-", "/")} {names[best.phase]} {best.score}
              </button>
              {onFollow && (
                <button type="button" onClick={onFollow}>
                  跟随最近时段
                </button>
              )}
            </div>
          )}
        </section>
      </div>
      <section className="blue-hour" aria-label="分时段拍摄条件">
        <div className="glow-line">
          <h2>{names[phase]}拍摄条件</h2>
          <span>— 缺测</span>
        </div>
        {item.azimuth != null && (
          <div className="glow-compass" aria-label={event + "方位 " + item.direction}>
            {[-30, -15, 0, 15, 30].map((delta) => (
              <span key={delta}>{(item.azimuth! + delta + 360) % 360}°</span>
            ))}
          </div>
        )}
        <div className="condition-grid condition-heading">
          <span>日期</span>
          <span>低云</span>
          <span>中云</span>
          <span>高云</span>
          <span>
            能见度<small>km</small>
          </span>
          <span>
            风速<small>m/s</small>
          </span>
          <span>评分</span>
        </div>
        {days.map((day) => {
          const r = day[phase];
          return (
            <button
              type="button"
              className="condition-grid"
              key={day.date}
              onClick={() => onSelect(day.date, phase)}
              aria-pressed={day.date === date}
            >
              <span>{day.date.slice(5).replace("-", "/")}</span>
              <span>{r.low}</span>
              <span>{r.mid}</span>
              <span>{r.high}</span>
              <span>{r.visibility}</span>
              <span>{r.wind}</span>
              <b>{r.ended ? "已过" : n(r.score)}</b>
            </button>
          );
        })}
        <p>各日{event}前后 90 分钟内的小时均值。首尾日期可能只覆盖部分时段。</p>
      </section>
    </>
  );
}

export function PhaseSwitch({
  phase,
  onChange,
}: {
  phase: Phase;
  onChange: (phase: Phase) => void;
}) {
  return (
    <div className="ridge-switch" aria-label="朝晚霞切换">
      {phases.map((p) => (
        <button key={p} type="button" aria-pressed={phase === p} onClick={() => onChange(p)}>
          <WeatherGlyph name={p} />
          {names[p]}
        </button>
      ))}
    </div>
  );
}
