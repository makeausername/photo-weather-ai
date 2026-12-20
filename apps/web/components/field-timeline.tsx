"use client";
import { useState, useEffect, type ReactNode } from "react";
import type { ProfessionalHourlyDataPoint as Hour } from "@photo-weather/shared";
import { localTime } from "./free-weather-data";

export function ticks(length: number, limit = 5) {
  const count = Math.min(length, limit);
  return Array.from({ length: count }, (_, i) =>
    Math.round(((length - 1) * i) / Math.max(1, count - 1)),
  );
}
export function percent(index: number, count: number) {
  return count < 2 ? 50 : (index * 100) / (count - 1);
}
export function metric(v: number | null | undefined, unit: string, precision = 0) {
  return typeof v === "number" && Number.isFinite(v) ? Number(v.toFixed(precision)) + unit : "—";
}
export function Metrics({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="field-facts">
      {items.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}
export function HourRail({
  rows,
  index,
  select,
  tz,
  focusRange,
  label,
}: {
  rows: readonly Hour[];
  index: number;
  select: (i: number) => void;
  tz: string;
  focusRange?: [number, number];
  label: string;
}) {
  const [running, setRunning] = useState(false);
  const count = rows.length;
  useEffect(() => {
    if (!running) return;
    const stop = () => setRunning(false);
    const id = setTimeout(() => {
      if (index + 1 >= count) stop();
      else select(index + 1);
    }, 900);
    document.addEventListener("visibilitychange", stop);
    return () => {
      clearTimeout(id);
      document.removeEventListener("visibilitychange", stop);
    };
  }, [running, index, count, select]);
  if (!count) return null;
  return (
    <div className="field-rail">
      <button
        type="button"
        aria-label={running ? "暂停播放" : label + "播放"}
        disabled={count === 1}
        onClick={() => {
          if (!running && index === count - 1) select(0);
          setRunning(!running);
        }}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path
            fill="currentColor"
            d={running ? "M5 4h5v16H5zM14 4h5v16h-5z" : "M6 3L21 12 6 21Z"}
          />
        </svg>
      </button>
      <div className="field-scale">
        <div className="field-ruler" aria-hidden="true">
          {focusRange && (
            <i style={{ left: focusRange[0] + "%", width: focusRange[1] - focusRange[0] + "%" }} />
          )}
          <b style={{ left: percent(index, count) + "%" }} />
        </div>
        <div className="field-stamps">
          {ticks(count).map((i) => (
            <span key={i}>{localTime(rows[i]!.time, tz)}</span>
          ))}
        </div>
        <input
          type="range"
          aria-label={label + "时间轴"}
          min={0}
          max={Math.max(count - 1, 1)}
          disabled={count < 2}
          step={1}
          value={index}
          aria-valuetext={localTime(rows[index]?.time, tz)}
          onChange={(e) => {
            setRunning(false);
            select(Number(e.target.value));
          }}
        />
      </div>
    </div>
  );
}

export function trace(values: readonly (number | null | undefined)[], y: (v: number) => number) {
  let path = "",
    move = true;
  values.forEach((v, i) => {
    if (v == null || !Number.isFinite(v)) {
      move = true;
      return;
    }
    path += (move ? "M" : "L") + percent(i, values.length) + " " + y(v) + " ";
    move = false;
  });
  return path;
}
