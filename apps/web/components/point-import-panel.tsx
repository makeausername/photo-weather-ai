"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import type { SelectedLocation } from "./selected-location";
import { systems, type System } from "./position-tools";
import {
  fileLimits,
  importSelection,
  parseRows,
  readPoints,
  trackPreview,
  type PointSample,
  type ImportKind,
} from "./point-import";

const modes = { photo: "照片 GPS", gpx: "GPX 轨迹", coords: "批量坐标" };
const accepts = {
  photo: ".jpg,.jpeg,.heic,.heif,.tif,.tiff,image/jpeg,image/heic,image/heif,image/tiff",
  gpx: ".gpx,application/gpx+xml",
  coords: ".txt,.csv,text/csv,text/plain",
};
export function PointImportPanel({
  inspect,
}: {
  inspect: (point: SelectedLocation | null) => void;
}) {
  const [kind, mode] = useState<ImportKind>("photo");
  const [points, load] = useState<PointSample[]>([]);
  const [system, setSystem] = useState<System>("WGS84"),
    [order, setOrder] = useState<"lat" | "lng">("lat");
  const [raw, input] = useState(""),
    [error, warn] = useState(""),
    [busy, pending] = useState(false),
    [index, move] = useState(0);
  const picker = useRef<HTMLInputElement>(null),
    request = useRef(0);
  useEffect(
    () => () => {
      request.current++;
    },
    [],
  );
  const point = points[index];
  const segment = point?.segment;
  const preview = useMemo(() => {
    if (kind !== "gpx" || points.length < 2) return null;
    const selected = points.filter((p) => p.segment === segment);
    const focused = selected.length > 1 && selected.length < points.length;
    return { ...trackPreview(focused ? selected : points), focused };
  }, [points, kind, segment]);
  function reset() {
    request.current++;
    move(0);
    load([]);
    warn("");
    pending(false);
    inspect(null);
  }
  async function read(file?: File) {
    reset();
    const id = request.current;
    pending(true);
    try {
      const selected = file
        ? await readPoints(file, kind, order, system)
        : parseRows(raw, order, system);
      if (id !== request.current) return;
      load(selected);
    } catch (e) {
      if (id === request.current)
        warn(e instanceof Error ? e.message : "读取失败，请检查文件格式。");
    } finally {
      if (id === request.current) pending(false);
    }
  }
  function select(i: number) {
    move(i);
    inspect(null);
  }
  return (
    <section className="pw-import" aria-label="文件导入">
      <div className="pw-modes">
        {(Object.keys(modes) as ImportKind[]).map((k) => (
          <button
            type="button"
            key={k}
            aria-pressed={k === kind}
            onClick={() => {
              reset();
              mode(k);
              input("");
            }}
          >
            {modes[k]}
          </button>
        ))}
      </div>
      <p>文件仅在本机读取。点击核对后，仅将选中点的坐标发送给本站校验地形。</p>
      {kind === "coords" && (
        <>
          <div className="pw-pair">
            <select
              aria-label="文件坐标系"
              value={system}
              onChange={(e) => {
                reset();
                setSystem(e.target.value as System);
              }}
            >
              {systems.map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
            <select
              aria-label="无表头时坐标顺序"
              value={order}
              onChange={(e) => {
                reset();
                setOrder(e.target.value as "lat" | "lng");
              }}
            >
              <option value="lat">纬度，经度</option>
              <option value="lng">经度，纬度</option>
            </select>
          </div>
          <p>每行一组，第三列可填名称。有经纬度表头时按表头读取。</p>
          <textarea
            aria-label="粘贴坐标列表"
            value={raw}
            onChange={(e) => {
              reset();
              input(e.target.value);
            }}
            maxLength={1048576}
            rows={3}
            placeholder={"纬度,经度,名称\n33.72084,111.64365,金顶"}
          />
        </>
      )}
      <div className="pw-filebar">
        <input
          ref={picker}
          type="file"
          hidden
          accept={accepts[kind]}
          key={kind}
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) {
              input("");
              void read(file);
            }
          }}
        />
        <button type="button" onClick={() => picker.current?.click()}>
          {kind === "photo" ? "选择原图" : kind === "gpx" ? "选择 GPX" : "选择 CSV / TXT"}
        </button>
        {kind === "coords" && raw.trim() ? (
          <button type="button" onClick={() => void read()}>
            读取文本
          </button>
        ) : (
          <span>
            {kind === "photo"
              ? "JPEG / HEIC / TIFF · "
              : kind === "gpx"
                ? "最多 3 万点 · "
                : "最多 5000 行 · "}
            {fileLimits[kind]} MB 以内
          </span>
        )}
      </div>
      {error && <span role="alert">{error}</span>}
      {busy && <span role="status">正在本机解析…</span>}
      {point && (
        <div className="pw-samples">
          {preview && <small>{preview.focused ? "当前轨迹段" : "全部点位"} · 橙色为选中点</small>}
          {preview && (
            <svg viewBox="0 0 300 116" role="img" aria-label="GPX 轨迹示意，橙色为当前点">
              <path
                d={preview.path}
                fill="none"
                stroke="#306653"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <circle
                cx={preview.project(point)[0]}
                cy={preview.project(point)[1]}
                r="5"
                fill="#b24c1d"
                stroke="white"
                strokeWidth="2"
              />
            </svg>
          )}
          <div>
            <b>{point.title}</b>
            <small>
              {index + 1} / {points.length}
            </small>
          </div>
          <span>
            纬度 {point.lat.toFixed(6)} · 经度 {point.lng.toFixed(6)}
            {point.alt !== undefined && " · 轨迹记录 " + Math.round(point.alt) + " m"}
          </span>
          {points.length > 1 && (
            <>
              <div>
                <button
                  type="button"
                  disabled={index === 0}
                  onClick={() => select(index - 1)}
                  aria-label="上一点"
                >
                  −
                </button>
                <input
                  aria-label="选择导入点"
                  type="range"
                  min={0}
                  max={points.length - 1}
                  step={1}
                  value={index}
                  onChange={(e) => select(Number(e.target.value))}
                />
                <button
                  type="button"
                  disabled={index === points.length - 1}
                  onClick={() => select(index + 1)}
                  aria-label="下一点"
                >
                  ＋
                </button>
              </div>
              {points.length <= 200 ? (
                <select
                  aria-label="按名称选择导入点"
                  value={index}
                  onChange={(e) => select(Number(e.target.value))}
                >
                  {points.map((p, i) => (
                    <option key={i} value={i}>
                      {i + 1}. {p.title}
                    </option>
                  ))}
                </select>
              ) : (
                <label>
                  跳到第{" "}
                  <input
                    aria-label="输入点序号"
                    type="number"
                    min={1}
                    max={points.length}
                    key={index}
                    defaultValue={index + 1}
                    onBlur={(e) => {
                      const n = e.target.valueAsNumber;
                      if (Number.isInteger(n) && n >= 1 && n <= points.length) select(n - 1);
                      else e.target.value = String(index + 1);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") e.currentTarget.blur();
                    }}
                  />{" "}
                  点
                </label>
              )}
            </>
          )}
          <div>
            <button
              type="button"
              className="pw-usepoint"
              onClick={() => inspect(importSelection(point, kind, system))}
            >
              核对选中点
            </button>
            <button
              type="button"
              onClick={() => {
                reset();
                input("");
              }}
            >
              清空
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
