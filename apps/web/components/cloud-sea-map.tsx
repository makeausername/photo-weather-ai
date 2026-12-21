"use client";

import { useEffect, useRef, useState } from "react";
import type { PublicMapConfig } from "../lib/map-config";
import { createAmap, createOsmMap, type MapEngine, type Relief } from "./map-engines";
import type { SelectedLocation } from "./selected-location";
import { apiBaseUrl, publicApiFetch } from "./api-client";
import { locationKey } from "./free-weather-data";

import { distanceMeters, sceneOf } from "./position-tools";
import { StudioTabs, StationSheet, FieldLegend, type Mode, type Studio } from "./map-studio";
import { WeatherOverlay, useRegionalWeather } from "./weather-overlay";
import type { Layer } from "./map-geometry";
import dynamic from "next/dynamic";
const PhotoFinder = dynamic(() => import("./photo-finder").then((m) => m.PhotoFinder), {
  ssr: false,
  loading: () => <p role="status">正在准备取景器…</p>,
});
import { TerrainCheck, NearbyPlace } from "./position-check";

export function CloudSeaMap({
  places,
  pinTitle,
  pinProvider,
  candidate,
  setCandidate,
  refine,
  selected,
  onSelect,
  onShowPlaces,
  scores,
  relief,
  studio,
  scoreLabel,
  children,
}: {
  readonly candidate: SelectedLocation | null;
  readonly setCandidate: React.Dispatch<React.SetStateAction<SelectedLocation | null>>;
  readonly scores?: ReadonlyMap<string, number>;
  readonly relief?: Relief;
  readonly studio?: Studio;
  readonly scoreLabel?: string;
  readonly children?: React.ReactNode;
  readonly refine?: SelectedLocation;
  readonly pinTitle?: string;
  readonly pinProvider?: string;
  readonly places: readonly SelectedLocation[];
  readonly selected: SelectedLocation | null;
  readonly onShowPlaces?: () => void;
  readonly onSelect: (place: SelectedLocation) => void;
}) {
  const score = selected ? scores?.get(locationKey(selected)) : undefined;
  const [choice, choose] = useState<Mode>("ridge");
  const [layer, setLayer] = useState<Layer>("speed");
  const active = !candidate ? studio : undefined;
  const mode = active ? choice : "ridge";
  const field = mode === "field";
  const region = useRegionalWeather(field ? selected : null);
  const samples = region.data?.frames.find(
    (f) => f.time === Date.parse(active?.rows[active.index]?.time ?? ""),
  )?.samples;
  const station = selected ? locationKey(selected) : "";
  const [visible, toggle] = useState(true);
  const container = useRef<HTMLDivElement>(null);
  const aim = useRef(false);
  const [aiming, setAiming] = useState(false);
  function resetCandidate() {
    aim.current = false;
    setAiming(false);
    setCandidate(null);
    engine.current?.clearCandidate();
  }
  function cancelSelection() {
    resetCandidate();
    setGroup([]);
    if (selected) engine.current?.focus(choice === "field" ? 11 : 13);
    else engine.current?.fit();
  }
  const engine = useRef<MapEngine | null>(null);
  const latest = useRef({ places, selected, onSelect });
  latest.current = { places, selected, onSelect };
  const [config, setConfig] = useState<PublicMapConfig | null>(null);
  const provider = config?.provider ?? "amap";
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [retry, setRetry] = useState(0);

  const lastRefinement = useRef<SelectedLocation | undefined>(undefined);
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
    resetCandidate();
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
      aiming: () => aim.current,
      move: (place: SelectedLocation) => {
        if (!disposed && aim.current)
          setCandidate((prev) =>
            // Resizing the map can round the initial center to a pixel at zoom 16.
            prev &&
            (locationKey(prev) === locationKey(place) ||
              (prev.id === lastRefinement.current?.id && distanceMeters(prev, place) < 2))
              ? prev
              : {
                  ...place,
                  sceneLocked: prev?.sceneLocked,
                  scene: prev?.sceneLocked ? sceneOf(prev) : undefined,
                },
          );
      },
      select: (place: SelectedLocation) => {
        if (aim.current) return;
        setGroup([]);
        resetCandidate();
        latest.current.onSelect(place);
      },
      candidate: (place: SelectedLocation) => {
        setGroup([]);
        setCandidate(place);
      },
      group: (value: readonly SelectedLocation[]) => {
        if (aim.current) return;
        resetCandidate();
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
    resetCandidate();
    setGroup([]);
  }, [places, selected]);

  useEffect(() => {
    const map = engine.current;
    if (loading || !map || !refine || lastRefinement.current === refine) return;
    lastRefinement.current = refine;
    map.clearCandidate();
    setGroup([]);
    aim.current = true;
    setAiming(true);
    map.refine(refine);
    setCandidate({ ...refine, scene: sceneOf(refine) });
    container.current?.scrollIntoView({ block: "center" });
  }, [loading, refine]);
  useEffect(() => {
    // Never forward a geocoder title to a different vendor. The label is
    // ephemeral and is not part of the point passed to selection handlers.
    const pin =
      pinTitle && station && provider === pinProvider
        ? { key: station, title: pinTitle }
        : undefined;
    if (!loading) engine.current?.decorate({ scores, pin, relief: visible ? relief : undefined });
  }, [loading, scores, relief, visible, config, station, pinProvider, pinTitle, provider]);
  useEffect(() => {
    if (!loading && field) engine.current?.focus(11);
  }, [field, station, loading]);
  return (
    <section data-mode={mode} className="pw-real-map" aria-label="云海地点地图">
      {active && (
        <StudioTabs
          mode={mode}
          choose={(m) => {
            if (m === "ridge" && choice !== "ridge") engine.current?.focus();
            setGroup([]);
            choose(m);
          }}
        />
      )}
      <div className="pw-map-viewport" hidden={mode === "lens"}>
        <div ref={container} className="pw-map-surface" aria-label="可缩放的地理底图" />
        {field && region.data && samples && !loading && !error && engine.current && (
          <WeatherOverlay
            map={engine.current}
            layer={layer}
            field={region.data}
            samples={samples}
          />
        )}
        {candidate ? (
          <div className="pw-map-instructions">待确认机位</div>
        ) : relief ? (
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
        {!active && !candidate && selected && scoreLabel && (
          <div className="field-map-score">
            <span>{scoreLabel}</span>
            <b>{score == null ? "—" : Math.round(score)} / 100</b>
          </div>
        )}
        {aiming && <div className="pw-crosshair" aria-hidden="true" />}
        {!loading && !error && provider !== "off" && (
          <button
            className="pw-aim"
            type="button"
            aria-pressed={aiming}
            onClick={() => {
              if (aim.current) {
                cancelSelection();
                return;
              }
              if (!engine.current) return;
              setGroup([]);
              engine.current.clearCandidate();
              aim.current = true;
              setAiming(true);
              const point = engine.current.center();
              setCandidate({
                ...point,
                sceneLocked:
                  !!selected &&
                  locationKey(selected) === locationKey(point) &&
                  selected.sceneLocked,
                scene:
                  selected && locationKey(selected) === locationKey(point)
                    ? sceneOf(selected)
                    : undefined,
              });
            }}
          >
            {aiming ? "退出准星" : "准星选点"}
          </button>
        )}
        <div className="pw-map-tools">
          <button type="button" aria-label="放大地图" onClick={() => engine.current?.zoom(1)}>
            ＋
          </button>
          <button type="button" aria-label="缩小地图" onClick={() => engine.current?.zoom(-1)}>
            −
          </button>
          <button type="button" onClick={cancelSelection} disabled={!selected}>
            回到
            <br />
            地点
          </button>
          <button
            type="button"
            onClick={() => {
              resetCandidate();
              setGroup([]);
              engine.current?.fit();
            }}
          >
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
      {active && mode === "lens" && <PhotoFinder key={station + active.date} studio={active} />}
      {active && field && !error && (
        <FieldLegend
          data={region.data}
          layer={layer}
          choose={setLayer}
          ready={!!samples?.some((p) => p[layer] != null)}
          retry={region.retry}
          tz={active.result.calendarBasis.timezone}
        />
      )}
      {active && mode !== "lens" && (
        <StationSheet
          key={station + mode + active.date}
          studio={active}
          field={field}
          score={score}
        />
      )}
      {candidate && (
        <div className="pw-map-selection" role="status">
          <div style={{ flexBasis: "100%" }}>
            <b>{aiming ? "拖动地图，让准星对准机位" : "已选地图位置"}</b>
            <small>
              纬度 {candidate.latitudeWgs84.toFixed(5)}° / 经度{" "}
              {candidate.longitudeWgs84.toFixed(5)}° · WGS84
            </small>
          </div>
          <TerrainCheck
            key={"dem" + candidate.id}
            point={candidate}
            onChange={(scene) => setCandidate({ ...candidate, scene, sceneLocked: true })}
          />
          {config?.reverse && config.reverse !== "off" && (
            <NearbyPlace key={candidate.id} point={candidate} />
          )}
          <button
            type="button"
            className="pw-mainbutton"
            onClick={() => {
              onSelect(candidate);
              resetCandidate();
            }}
          >
            查看此处预报
          </button>
          <button type="button" onClick={cancelSelection}>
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
      {!candidate && mode === "ridge" && children}
      <div className="pw-basemap-footer" hidden={mode === "lens"}>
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
