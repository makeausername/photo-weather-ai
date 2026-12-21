"use client";
import { useEffect, useMemo, useState } from "react";
import type {
  ProfessionalHourlyDataPoint as Hour,
  ForecastCalculationResult as Forecast,
} from "@photo-weather/shared";
import { publicApiFetch } from "./api-client";
import type { SelectedLocation } from "./selected-location";
import { localTime } from "./free-weather-data";
import { metric, Metrics, trace } from "./field-timeline";
import type { sceneContext, TerrainEvidence } from "./position-tools";
import type { Relief } from "./map-engines";

type Column = {
  time: number;
  bottom: number | null;
  top: number | null;
  state: "clear" | "cloud" | "open" | "missing";
};
type Terrain = {
  grid: number[] | null;
  profile: number[] | null;
  local?: {
    datasetVersion: string;
    low?: number;
    high?: number;
    seaLevelPatch?: boolean;
    elevationMeters: number;
    valleyBearing: number;
    ridgeBearing: number;
    horizon?: (number | null)[];
    validRays: number;
    validSamples: number;
    relief10km: number | null;
    relief20km: number | null;
    nearRelief: number;
    valleyDistance: number;
  };
  bounds: Relief["bounds"];
  columns: Column[];
};

export function stationTerrain(local?: Terrain["local"]): TerrainEvidence | undefined {
  if (!local || local.low == null || local.high == null) return undefined;
  return {
    dataset: local.datasetVersion,
    elevation: local.elevationMeters,
    low: local.low,
    high: local.high,
    nearRelief: local.nearRelief,
    ridgeBearing: local.ridgeBearing,
    rays: local.validRays,
    seaLevelPatch: local.seaLevelPatch,
  };
}
// Interpolate the elevation grid in WGS84. Keep the underlying labels and roads visible.
function contours({ grid, bounds }: Terrain): Relief | undefined {
  if (bounds[1] >= bounds[3] || !grid || ![81, 10201].includes(grid.length)) return;
  const side = Math.sqrt(grid.length),
    cells = side - 1,
    size = side === 101 ? 600 : 640;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const img = ctx.createImageData(size, size);
  const low = Math.min(...grid),
    span = Math.max(100, Math.max(...grid) - low);
  // Shape-preserving cubic, first along parallels, then meridians.
  // Zero slope at extrema prevents inventing peaks between DEM samples.
  const tangent = (a: number, b: number) => (a * b <= 0 ? 0 : (2 * a * b) / (a + b));
  const interpolate = (a: number, b: number, c: number, d: number, t: number) => {
    const m = tangent(b - a, c - b),
      n = tangent(c - b, d - c);
    return b + (c - b) * t * t * (3 - 2 * t) + t * (1 - t) * ((1 - t) * m - t * n);
  };
  const expand = (
    input: ArrayLike<number>,
    start: number,
    step: number,
    output: Float32Array,
    offset: number,
    stride: number,
  ) => {
    for (let i = 0; i < cells; i++) {
      const a = input[start + Math.max(i - 1, 0) * step]!,
        b = input[start + i * step]!,
        c = input[start + (i + 1) * step]!,
        d = input[start + Math.min(i + 2, cells) * step]!;
      for (let k = 0; k < size / cells; k++) {
        output[offset + ((i * size) / cells + k) * stride] = interpolate(
          a,
          b,
          c,
          d,
          ((k + 0.5) * cells) / size,
        );
      }
    }
  };
  const lines = new Float32Array(side * size),
    surface = new Float32Array(size * size);
  for (let i = 0; i < side; i++) expand(grid, i * side, 1, lines, i * size, 1);
  for (let i = 0; i < size; i++) expand(lines, i, size, surface, i, size);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const p = y * size + x,
        z = surface[p]!;
      const dx = surface[x === size - 1 ? p : p + 1]! - z;
      const dy = surface[y === size - 1 ? p : p + size]! - z;
      const slope = Math.hypot(dx, dy);
      const distance = Math.abs(z - Math.round(z / 100) * 100);
      const line = slope < 0.05 ? 0 : Math.max(0, 1 - distance / slope);
      const light = Math.max(-48, Math.min(48, (dx + dy) * 6)) - line * 54;
      const h = (z - low) / span,
        idx = 4 * (y * size + x);
      img.data[idx] = 60 + 164 * h + light;
      img.data[idx + 1] = 131 + 84 * h + light;
      img.data[idx + 2] = 126 + 37 * h + light;
      img.data[idx + 3] = 164 + line * 72;
    }
  ctx.putImageData(img, 0, 0);
  return {
    url: canvas.toDataURL(),
    bounds,
    source: side === 101 ? "等高距 100 m · GLO-30" : undefined,
  };
}

export function useMountain(place: SelectedLocation | null, refresh: number) {
  const latitude = place?.latitudeWgs84,
    longitude = place?.longitudeWgs84;
  const key = latitude + "," + longitude;
  const [data, setData] = useState<{ key: string; terrain: Terrain | null }>();
  const [retry, again] = useState(0);
  useEffect(() => {
    if (latitude == null || longitude == null) return;
    const controller = new AbortController();
    setData(undefined);
    publicApiFetch<Terrain>("/maps/profile", {
      method: "POST",
      body: JSON.stringify({ latitude, longitude }),
      signal: controller.signal,
    })
      .then((terrain) => {
        if (!controller.signal.aborted) setData({ key, terrain });
      })
      .catch(() => {
        if (!controller.signal.aborted) setData({ key, terrain: null });
      });
    return () => controller.abort();
  }, [key, latitude, longitude, refresh, retry]);
  const terrain = data?.key === key ? data.terrain : undefined;
  const relief = useMemo(() => (terrain ? contours(terrain) : undefined), [terrain]);
  return { terrain, relief, retry: () => again((v) => v + 1) };
}
export function columnAt(columns: Column[], time: number) {
  return columns.find((c) => c.time === Math.round(time / 3600000) * 3600000);
}
export function MountainPanel({
  context,
  mountain,
  rows,
  result,
  index,
}: {
  context: ReturnType<typeof sceneContext>;
  mountain: ReturnType<typeof useMountain>;
  rows: readonly Hour[];
  result: Forecast;
  date: string;
  index: number;
  select: (i: number) => void;
}) {
  const { terrain } = mountain;
  const tz = result.calendarBasis.timezone;
  const row = rows[index];
  const profile = terrain?.profile;
  const local = terrain?.local;
  const gridHeight = local?.elevationMeters ?? profile?.[Math.floor(profile.length / 2)];
  const forecastHeight = result.terrainSummary.elevationMeters;
  const mismatch =
    gridHeight != null && forecastHeight != null && Math.abs(gridHeight - forecastHeight) > 500;
  const point = local?.elevationMeters ?? (mismatch ? gridHeight : forecastHeight ?? gridHeight);
  const column = terrain && row ? columnAt(terrain.columns, Date.parse(row.time)) : undefined;
  const top = column?.top,
    bottom = column?.bottom;
  const delta = !mismatch && point != null && top != null ? point - top : null;
  const base = profile
    ? Math.min(...profile, point ?? Infinity, bottom ?? Infinity, top ?? Infinity) - 60
    : 0;
  const range = profile
    ? Math.max(
        150,
        Math.max(...profile, point ?? -Infinity, top ?? -Infinity, bottom ?? -Infinity) - base,
      )
    : 1;
  const y = (z: number) => 100 - ((z - base) * 80) / range;
  return (
    <section className="mountain-profile">
      <div className="field-block">
        <div className="field-title">
          <h2>机位与{context.subject}云层</h2>
          <span>
            {row ? localTime(row.time, tz) : "无预报"} ·{" "}
            {local ? (context.valley ? "谷地方向" : "低点方向") : "东西剖面"}
          </span>
        </div>
        <strong className="field-headline">
          {terrain === undefined
            ? "采样中…"
            : !terrain
              ? "地形暂不可用"
              : mismatch
                ? "机位海拔不一致，暂停比较"
                : delta != null
                  ? delta === 0
                    ? "接近估算云顶"
                    : (delta > 0 ? "高出云顶约 " : "低于云顶约 ") + metric(Math.abs(delta), " m")
                  : column?.state === "clear"
                    ? context.subject + "低云不集中"
                    : column?.state === "open"
                      ? "云顶高度待确认"
                      : "暂无云层高度"}
        </strong>
        {terrain === null && (
          <button className="pw-softbutton" type="button" onClick={mountain.retry}>
            重试采样
          </button>
        )}
        {profile && point != null && (
          <>
            <div className="mountain-plot">
              <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
                <defs>
                  <linearGradient id="relief-fill" x2="0" y2="1">
                    <stop stopColor="#98b798" />
                    <stop offset="1" stopColor="#176454" />
                  </linearGradient>
                </defs>
                <path d={trace(profile, y) + "L100 100H0Z"} fill="url(#relief-fill)" />
                {top != null && bottom != null && (
                  <rect
                    x="0"
                    y={y(top)}
                    width="100"
                    height={y(bottom) - y(top)}
                    fill="#80d6e5"
                    opacity=".56"
                  />
                )}
                {[bottom, top].map(
                  (z, i) =>
                    z != null && (
                      <line
                        key={i}
                        x1="0"
                        x2="100"
                        y1={y(z)}
                        y2={y(z)}
                        stroke="#148ca3"
                        vectorEffect="non-scaling-stroke"
                        strokeDasharray="3 2"
                      />
                    ),
                )}
              </svg>
              <b style={{ top: y(point) + "%" }}>{metric(point, " m")}</b>
            </div>
            <div className="mountain-caption">
              <span>{local ? ((local.valleyBearing + 180) % 360) + "°" : "西"} 5 km</span>
              <span>
                云底 {metric(bottom, " m")} · 云顶 {metric(top, " m")}
              </span>
              <span>{local ? local.valleyBearing + "°" : "东"} 5 km</span>
            </div>
          </>
        )}
        {gridHeight != null &&
          forecastHeight != null &&
          Math.round(forecastHeight) !== Math.round(gridHeight) && (
            <p className="field-note">
              预报机位 {metric(forecastHeight, " m")} · 剖面中心栅格 {metric(gridHeight, " m")}
              {mismatch ? "，请核对机位坐标和海拔。" : ""}
            </p>
          )}
        <Metrics
          items={[
            ["机位低云", metric(row?.cloudLowPercent, "%")],
            ["相对湿度", metric(row?.relativeHumidityPercent, "%")],
            ["机位风速", metric(row?.windSpeedMs, " m/s", 1)],
          ]}
        />
        {local && (
          <>
            <p className="field-note">
              5 km 内最低点在 {local.valleyBearing}°，距机位 {metric(local.valleyDistance, " m")} ·
              最高点在 {local.ridgeBearing}°
            </p>
            <Metrics
              items={[
                ["10 km 起伏", metric(local.relief10km, " m")],
                ["20 km 起伏", metric(local.relief20km, " m")],
                ["有效方位", local.validRays + "/360"],
              ]}
            />
            {local.nearRelief >= 100 && (
              <p className="field-note">
                百米内高差约 {metric(local.nearRelief, " m")}，请核对定位和实际机位海拔。
              </p>
            )}
          </>
        )}
        <details>
          <summary>地形与云层估算依据</summary>
          <p>
            {local ? (
              <>
                Copernicus GLO-30 约 30 m 地表模型。5 km 内有效采样 {local.validSamples}{" "}
                点，按真北顺时针取最低点方向，向两侧各延伸 5 km。地图按约 100 m
                网格绘制。远处起伏为径向抽样，地平线估算至 30 km，缺测方向不作判断。版本{" "}
                {local.datasetVersion}。
              </>
            ) : (
              "Open-Meteo 高程网格间距约 1.25 km，等高距 100 m，东西向剖面取 25 点。谷地取剖面最低点。"
            )}
            优先采用本地 DEM 机位高程，缺测时参考预报海拔及剖面中心栅格。按等压面云量 ≥ 50% 寻找距地
            3 km
            内的最低云层，用相邻层中点估算边界。横线只用于高度比较，无法判断实际覆盖范围或现场遮挡。
          </p>
          {local && (
            <p style={{ overflowWrap: "anywhere" }}>
              produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and
              Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all
              rights reserved.
            </p>
          )}
        </details>
      </div>
    </section>
  );
}
