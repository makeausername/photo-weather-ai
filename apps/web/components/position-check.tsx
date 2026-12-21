"use client";

import { regionLabel } from "@photo-weather/shared";
import { useEffect, useRef, useState } from "react";
import type { SelectedLocation } from "./selected-location";
import { publicApiFetch } from "./api-client";
import { nearbyAddress } from "./location-lookup";
import {
  parsePoint,
  systems,
  stationLandform,
  terrainAdvice,
  scenes,
  terrainScene,
  type PhotoScene,
  type System,
  type TerrainEvidence,
} from "./position-tools";
import "./position.css";

export function CoordinateForm({ inspect }: { inspect: (p: SelectedLocation | null) => void }) {
  const [raw, input] = useState(""),
    [name, rename] = useState(""),
    [order, reorder] = useState<"lat" | "lng">("lat"),
    [system, convert] = useState<System>("WGS84"),
    [error, warn] = useState("");
  return (
    <form
      className="pw-precise"
      onChange={() => {
        warn("");
        inspect(null);
      }}
      onSubmit={(event) => {
        event.preventDefault();
        try {
          inspect(parsePoint(raw, order, system, name));
          warn("");
        } catch (e) {
          warn((e as Error).message);
        }
      }}
    >
      <label>
        坐标来源
        <select value={system} onChange={(e) => convert(e.target.value as System)}>
          {systems.map((s, i) => (
            <option value={s} key={s}>
              {s} · {["GPS", "天地图", "高德", "百度"][i]}
            </option>
          ))}
        </select>
      </label>
      <label>
        粘贴顺序
        <select value={order} onChange={(e) => reorder(e.target.value as "lat" | "lng")}>
          <option value="lat">纬度，经度</option>
          <option value="lng">经度，纬度</option>
        </select>
      </label>
      <label>
        十进制度坐标
        <input
          value={raw}
          onChange={(e) => input(e.target.value)}
          autoComplete="off"
          placeholder={order === "lat" ? "33.72084, 111.64365" : "111.64365, 33.72084"}
          maxLength={68}
          required
        />
      </label>
      <label>
        机位名称（可选）
        <input
          value={name}
          maxLength={48}
          placeholder="例如，东侧观景台"
          onChange={(e) => rename(e.target.value)}
        />
      </label>
      {error && <span role="alert">{error}</span>}
      <button type="submit">核对坐标</button>
    </form>
  );
}

export function NearbyPlace({ point }: { point: SelectedLocation }) {
  const [label, setLabel] = useState(""),
    [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  async function lookup() {
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    try {
      const info = await nearbyAddress(
        { latitude: point.latitudeWgs84, longitude: point.longitudeWgs84 },
        controller.signal,
      );
      if (!controller.signal.aborted)
        setLabel((info.available && (info.address || info.name)) || "暂无附近地名，仍可查询预报");
    } catch {
      if (!controller.signal.aborted) setLabel("地名查询失败，仍可查询预报");
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  return label ? (
    <div style={{ overflowWrap: "anywhere", flexBasis: "100%" }}>附近参考 · {label}</div>
  ) : (
    <button type="button" disabled={busy} onClick={() => void lookup()}>
      {busy ? "查询中…" : "查询附近地名"}
    </button>
  );
}

export function TerrainCheck({
  point,
  onChange,
}: {
  point: SelectedLocation;
  onChange?: (s: PhotoScene) => void;
}) {
  const [data, set] = useState<TerrainEvidence | null>();
  const { latitudeWgs84: latitude, longitudeWgs84: longitude } = point;
  useEffect(() => {
    set(undefined);
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void publicApiFetch<TerrainEvidence>("/maps/profile?mode=verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ latitude, longitude }),
        signal: controller.signal,
        cache: "no-store",
      })
        .then((result) => {
          if (!controller.signal.aborted) set(result);
        })
        .catch(() => {
          if (!controller.signal.aborted) set(null);
        });
    }, 650);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [latitude, longitude]);
  const scene = terrainScene(point, data);
  const choice = onChange && (
    <label className="pw-scene">
      拍摄主体
      <select value={scene} onChange={(e) => onChange(e.target.value as PhotoScene)}>
        {Object.entries(scenes).map(([id, name]) => (
          <option key={id} value={id}>
            {name}
          </option>
        ))}
      </select>
    </label>
  );
  if (!data)
    return (
      <>
        {choice}
        <div className="pw-dem" role="status">
          {data === null
            ? "本地地形数据不足或暂不可用，请核对坐标后继续。"
            : "正在核对机位海拔和周边地形…"}
        </div>
      </>
    );
  const { low, high, elevation, nearRelief, ridgeBearing, rays } = data;
  const percent =
    high === low ? 50 : Math.min(100, Math.max(0, (100 * (elevation - low)) / (high - low)));
  const warning = terrainAdvice(data, scene);
  return (
    <>
      {choice}
      <div className="pw-dem" role="status">
        <div>
          <strong>海拔约 {Math.round(elevation)} m</strong>
          <span>100 m 内起伏 {Math.round(nearRelief)} m</span>
        </div>
        {data.pointRegion && (
          <p>
            机位归属参考 · {regionLabel(data.pointRegion)} ·{" "}
            <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">
              © OpenStreetMap 贡献者
            </a>
          </p>
        )}
        <div>机位地形 · {stationLandform(data)}</div>
        <div className="pw-dem-scale" aria-hidden>
          <i style={{ left: percent + "%" }} />
        </div>
        <div>
          <span>低 {Math.round(low)} m</span>
          <span>5 km 采样范围</span>
          <span>高 {Math.round(high)} m</span>
        </div>
        <div title={data.dataset}>
          本地 DEM · 遮挡采样 {rays}/360 方位
          {high > elevation + 1 ? " · 最高点 " + ridgeBearing + "°" : ""}
        </div>
        {warning && <span role="note">{warning}</span>}
      </div>
    </>
  );
}

export function InspectPosition({
  point,
  reverse,
  onScene,
  confirm,
  refine,
  cancel,
}: {
  point: SelectedLocation;
  reverse: boolean;
  onScene: (s: PhotoScene) => void;
  confirm: () => void;
  refine?: () => void;
  cancel: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.focus({ preventScroll: true });
    ref.current?.scrollIntoView({ block: "start" });
  }, [point.id]);
  return (
    <div className="pw-inspect" ref={ref} tabIndex={-1} aria-label="确认机位">
      <strong>{point.name}</strong>
      <span>{point.coordinateSource}</span>
      {/^osm:\d+$/.test(point.id) && (
        <a
          href={"https://www.openstreetmap.org/node/" + point.id.slice(4)}
          target="_blank"
          rel="noreferrer"
        >
          查看原始点位 · © OpenStreetMap 贡献者
        </a>
      )}
      <span>
        纬度 {point.latitudeWgs84.toFixed(6)}° · 经度 {point.longitudeWgs84.toFixed(6)}°
      </span>
      <TerrainCheck point={point} onChange={onScene} />
      <div>
        <button type="button" onClick={confirm}>
          使用该机位
        </button>
        {refine && (
          <button type="button" onClick={refine}>
            地图微调
          </button>
        )}
        {reverse && <NearbyPlace point={point} />}
        <button type="button" onClick={cancel}>
          返回
        </button>
      </div>
    </div>
  );
}
