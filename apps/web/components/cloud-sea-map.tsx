"use client";

import { useEffect, useRef, useState } from "react";
import type { PublicMapConfig } from "../lib/map-config";
import { createAmap, createOsmMap, type MapEngine, type Relief } from "./map-engines";
import type { SelectedLocation } from "./selected-location";
import { apiBaseUrl, publicApiFetch } from "./api-client";
import { locationKey } from "./free-weather-data";

function NearbyPlace({ point }: { point: SelectedLocation }) {
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  async function lookup() {
    setBusy(true);
    try {
      const info = await publicApiFetch<{ available: boolean; address?: string; name?: string }>(
        "/search/reverse-geocode?lat=" + point.latitudeWgs84 + "&lng=" + point.longitudeWgs84,
        { cache: "no-store" },
      );
      setLabel((info.available && (info.address || info.name)) || "暂无附近地名，仍可查询预报");
    } catch {
      setLabel("地名查询失败，仍可查询预报");
    } finally {
      setBusy(false);
    }
  }
  return label ? (
    <div style={{ overflowWrap: "anywhere", flexBasis: "100%" }}>{label}</div>
  ) : (
    <button type="button" disabled={busy} onClick={() => void lookup()}>
      {busy ? "查询中…" : "查询附近地名"}
    </button>
  );
}

export function CloudSeaMap({
  places,
  selected,
  onSelect,
  onShowPlaces,
  scores,
  relief,
  scoreLabel,
  children,
}: {
  readonly scores?: ReadonlyMap<string, number>;
  readonly relief?: Relief;
  readonly scoreLabel?: string;
  readonly children?: React.ReactNode;
  readonly places: readonly SelectedLocation[];
  readonly selected: SelectedLocation | null;
  readonly onShowPlaces?: () => void;
  readonly onSelect: (place: SelectedLocation) => void;
}) {
  const score = selected ? scores?.get(locationKey(selected)) : undefined;
  const [visible, toggle] = useState(true);
  const container = useRef<HTMLDivElement>(null);
  const engine = useRef<MapEngine | null>(null);
  const latest = useRef({ places, selected, onSelect });
  latest.current = { places, selected, onSelect };
  const [config, setConfig] = useState<PublicMapConfig | null>(null);
  const provider = config?.provider ?? "amap";
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [retry, setRetry] = useState(0);
  const [candidate, setCandidate] = useState<SelectedLocation | null>(null);
  const [group, setGroup] = useState<readonly SelectedLocation[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    publicApiFetch<PublicMapConfig>("/maps/config", { signal: controller.signal })
      .then((value) => {
        setConfig(value);
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setError("底图配置暂时不可用，请重试。");
          setLoading(false);
        }
      });
    return () => controller.abort();
  }, [retry]);
  useEffect(() => {
    if (!container.current || !config) return;
    if (provider === "off") {
      setLoading(false);
      setError("底图已关闭，可使用地点搜索或手动输入坐标。");
      return;
    }
    if ((provider === "tianditu" && !config.tdtKey) || (provider === "amap" && !config.amapKey)) {
      setLoading(false);
      setError("地图暂未配置，仍可从地点列表查询预报。");
      return;
    }
    let disposed = false;
    let instance: MapEngine | null = null;
    let observer: ResizeObserver | null = null;
    setLoading(true);
    setError("");
    setGroup([]);
    setCandidate(null);
    engine.current?.clearCandidate();
    let calls = 0,
      failures = 0,
      timer: number | undefined;
    const flush = () => {
      window.clearTimeout(timer);
      timer = undefined;
      if (!config.ticket || !calls) return;
      void fetch(apiBaseUrl + "/maps/usage", {
        method: "POST",
        keepalive: true,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ticket: config.ticket, calls, failures }),
      }).catch(() => {});
    };
    const count = (failed: boolean) => {
      if (disposed || !config.ticket) return;
      calls++;
      if (failed) failures++;
      if (provider === "amap" || calls % 128 === 0) flush();
      else timer ??= window.setTimeout(flush, 1800);
    };
    window.addEventListener("pagehide", flush);
    const events = {
      tile: count,
      select: (place: SelectedLocation) => {
        setGroup([]);
        setCandidate(null);
        engine.current?.clearCandidate();
        latest.current.onSelect(place);
      },
      candidate: (place: SelectedLocation) => {
        setGroup([]);
        setCandidate(place);
      },
      group: (value: readonly SelectedLocation[]) => {
        setCandidate(null);
        engine.current?.clearCandidate();
        setGroup(value);
      },
      status: (message: string) => {
        if (!disposed) setError(message);
      },
    };
    const create = provider === "amap" ? createAmap : createOsmMap;
    create(container.current, config, events)
      .then((map) => {
        if (disposed) {
          map.destroy();
          return;
        }
        if (provider === "amap") count(false);
        instance = map;
        engine.current = map;
        map.update(latest.current.places, latest.current.selected);
        map.interact(true);
        observer = new ResizeObserver(() => {
          map.resize();
          map.interact(true);
        });
        observer.observe(container.current!);
        setLoading(false);
      })
      .catch(() => {
        if (!disposed) {
          setLoading(false);
          if (provider === "amap") count(true);
          setError("底图加载失败，请稍后重试；仍可从地点列表查询预报。");
        }
      });
    return () => {
      window.removeEventListener("pagehide", flush);
      if (timer !== undefined) flush();
      disposed = true;
      observer?.disconnect();
      instance?.destroy();
      engine.current = null;
    };
  }, [config, provider]);
  useEffect(() => {
    engine.current?.update(places, selected);
    setCandidate(null);
    engine.current?.clearCandidate();
    setGroup([]);
  }, [places, selected]);

  useEffect(() => {
    if (!loading) engine.current?.decorate({ scores, relief: visible ? relief : undefined });
  }, [loading, scores, relief, visible, config]);
  return (
    <section className="pw-real-map" aria-label="云海地点地图">
      <div className="pw-map-viewport">
        <div ref={container} className="pw-map-surface" aria-label="可缩放的地理底图" />
        {relief ? (
          <button
            type="button"
            aria-pressed={visible}
            className="pw-map-instructions"
            onClick={() => toggle(!visible)}
          >
            {visible ? "隐藏" : "显示"}等高线
          </button>
        ) : (
          <div className="pw-map-instructions">点选位置 · 查看预报</div>
        )}
        {selected && scoreLabel && (
          <div className="field-map-score">
            <span>{scoreLabel}</span>
            <b>{score == null ? "—" : Math.round(score)} / 100</b>
          </div>
        )}
        <div className="pw-map-tools">
          <button type="button" aria-label="放大地图" onClick={() => engine.current?.zoom(1)}>
            ＋
          </button>
          <button type="button" aria-label="缩小地图" onClick={() => engine.current?.zoom(-1)}>
            −
          </button>
          <button type="button" onClick={() => engine.current?.focus()} disabled={!selected}>
            回到
            <br />
            地点
          </button>
          <button type="button" onClick={() => engine.current?.fit()}>
            全部
            <br />
            地点
          </button>
        </div>
        {loading && (
          <div className="pw-map-feedback" role="status">
            正在加载地图…
          </div>
        )}
        {error && (
          <div className="pw-map-feedback" role="status">
            <span>{error}</span>
            {onShowPlaces && (
              <button type="button" onClick={onShowPlaces}>
                地点列表
              </button>
            )}
            <button type="button" onClick={() => setRetry((v) => v + 1)}>
              重试
            </button>
          </div>
        )}
      </div>
      {candidate && (
        <div className="pw-map-selection" role="status">
          <div style={{ flexBasis: "100%" }}>
            <b>已选地图位置</b>
            <small>
              纬度 {candidate.latitudeWgs84.toFixed(5)}° / 经度{" "}
              {candidate.longitudeWgs84.toFixed(5)}° · WGS84
            </small>
          </div>
          {(config?.search === "amap" || config?.search === "tianditu") && (
            <NearbyPlace key={candidate.id} point={candidate} />
          )}
          <button
            type="button"
            className="pw-mainbutton"
            onClick={() => {
              onSelect(candidate);
              setCandidate(null);
              engine.current?.clearCandidate();
            }}
          >
            查看此处预报
          </button>
          <button
            type="button"
            onClick={() => {
              setCandidate(null);
              engine.current?.clearCandidate();
            }}
          >
            取消
          </button>
        </div>
      )}
      {group.length > 0 && (
        <div className="pw-map-selection pw-map-group" aria-label="附近地点">
          <b>这些地点距离较近</b>
          <button type="button" onClick={() => setGroup([])}>
            收起
          </button>
          {group.map((place) => (
            <button
              type="button"
              key={locationKey(place)}
              onClick={() => {
                onSelect(place);
                setGroup([]);
              }}
            >
              {place.name}
            </button>
          ))}
        </div>
      )}
      {children}
      <div className="pw-basemap-footer">
        <span>
          {!config
            ? "地理底图"
            : provider === "amap"
              ? "高德地图 · 地理底图"
              : provider === "tianditu"
                ? "天地图 · 地理底图"
                : provider === "off"
                  ? "底图关闭"
                  : "OpenStreetMap · 本地预览"}
        </span>
        <span>
          {visible && relief
            ? relief.source ?? "等高线插值 · Open-Meteo"
            : "底图不代表实时云海范围"}
        </span>
      </div>
    </section>
  );
}
