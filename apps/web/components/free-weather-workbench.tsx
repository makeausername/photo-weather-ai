"use client";
import { WeatherAlerts } from "../app/forecast/weather-alerts";
import { SupportEntry } from "./voluntary-support";

import Link from "next/link";
import dynamic from "next/dynamic";
import { useEffect, useMemo, useRef, useState } from "react";
import type {
  ForecastCalculationResult,
  ForecastHorizon,
  ForecastQueryInput,
  ForecastTarget,
  ProfessionalHourlyDataPoint,
} from "@photo-weather/shared";
import {
  requestForecastCalculation,
  freshForecast,
  defaultSuccessCacheTtlMs,
} from "../app/forecast/forecast-request-client";
import { weatherDateKey, summarizeWeatherHours } from "../app/forecast/general-weather-data";
import { HourlyWeatherMatrix } from "../app/forecast/hourly-weather-matrix";
import {
  hourlyColumnGroups,
  hourlyColumnVisibility,
  type HourlyColumnGroup,
} from "../app/forecast/professional-hourly-columns";
import { ReportShareButton } from "../app/forecast/report-share-button";
import { buildShareDocument } from "../app/forecast/report-share-document";
import { buildPhotographyOutlook } from "../app/forecast/photography-outlook";
import { PointImportPanel } from "./point-import-panel";
import { SpotPicker } from "./spot-picker";
import "./spot-picker.css";
import {
  groupPlaces,
  commercial,
  placeAddress,
  searchLocations,
  type LookupResult,
} from "./location-lookup";
import { momentKey, rememberMoment, selectWeatherHour, type MapMoment } from "./finder-state";
import { CoordinateForm, InspectPosition, TerrainCheck } from "./position-check";
import { useNearbyTitle } from "./station-context";
import {
  distanceMeters,
  distanceLabel,
  provinces,
  shortNearbyTitle,
  sceneContext,
} from "./position-tools";
import { publicApiFetch } from "./api-client";
import {
  buildForecastRequestPayload,
  coordinateOnly,
  parseRecentSelectedLocation,
  buildForecastUrlFromSelectedLocation,
  selectedLocationFromBrowserGeolocation,
  selectedLocationFromForecastQuery,
  selectedLocationFromSearchResult,
  type SelectedLocation,
} from "./selected-location";
import { MountainPanel, useMountain, stationTerrain } from "./mountain-panel";
import { WeatherPanel } from "./weather-panel";
import { CloudSeaMap } from "./cloud-sea-map";
import { usePublicSiteSettings } from "./public-site-settings";
import { WeatherGlyph } from "./weather-glyph";
import {
  addRecent,
  glowScore,
  nightEvent,
  nightTime,
  emptyLibrary,
  formatWeatherNumber as n,
  freeStorageKey,
  hoursForDate,
  localTime,
  localWindow,
  locationKey,
  parseLocalLibrary,
  presetLocations,
  scoreAvailable,
  toggleFavorite,
  type LocalWeatherLibrary,
} from "./free-weather-data";

import { GlowPanel, PhaseSwitch } from "./glow-panel";
import {
  glowConditions,
  restoreChoice,
  selectWindow,
  type Phase,
  choiceForStation,
  type ViewChoice,
} from "./glow-conditions";

export type WeatherView = "sun" | "stars" | "map" | "weather";
const SkyView = dynamic(() => import("./sky-view/sky-view"), {
  ssr: false,
  loading: () => (
    <p role="status" className="pw-muted-note">
      正在绘制星图…
    </p>
  ),
});
const refineKey = "zhuguang-refine:v1";
const sessionViewKey = "zhuguang-free-view:v1";
const targets: Record<WeatherView, ForecastTarget> = {
  sun: "glow",
  stars: "astro",
  map: "cloud_sea",
  weather: "general",
};
const headings: Record<WeatherView, [string, string]> = {
  sun: ["日出日落与云层变化", "朝霞与晚霞预报"],
  stars: ["月光、云量与观测时段", "星空与银河观测"],
  map: ["地图选点，查看当地预报", "云海地图"],
  weather: ["温度、降水与逐小时变化", "天气与拍摄条件"],
};
function RangeOptions() {
  return (
    <>
      <option value="24h">24 小时</option>
      <option value="48h">48 小时</option>
      <option value="72h">72 小时</option>
      <option value="7d">7 天</option>
    </>
  );
}
type SearchPlace = LookupResult["results"][number];

export function FreeWeatherWorkbench({
  view = "sun",
  initialQuery,
}: {
  readonly view?: WeatherView;
  readonly initialQuery?: ForecastQueryInput;
}) {
  const { config: siteSettings, refresh: refreshSiteSettings } = usePublicSiteSettings();
  const [library, setLibrary] = useState<LocalWeatherLibrary>(emptyLibrary);
  const [location, setLocation] = useState<SelectedLocation | null>(
    initialQuery ? selectedLocationFromForecastQuery(initialQuery) : null,
  );
  const [loaded, setLoaded] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [horizon, setHorizon] = useState<ForecastHorizon>(initialQuery?.horizon ?? "72h");
  const [result, setResult] = useState<ForecastCalculationResult | null>(null);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [search, setSearch] = useState(""),
    [searching, setSearching] = useState(false),
    [searchError, setSearchError] = useState("");
  const [places, setPlaces] = useState<SearchPlace[]>([]),
    [manual, setManual] = useState(false);
  const [candidate, setCandidate] = useState<SelectedLocation | null>(null);
  const [picker, setPicker] = useState<"library" | "import" | null>(null);
  const [refine, setRefine] = useState<SelectedLocation>();
  const [preview, inspect] = useState<SelectedLocation | null>(null);
  const [showDistant, setShowDistant] = useState(false);
  const [anchor, setAnchor] = useState<SelectedLocation | null>(null);
  const [area, setArea] = useState("");
  // Only the dropdown changes the pinned scope. A suggested retry belongs to its results.
  const [retryArea, setRetryArea] = useState<{ code: string; name: string } | null>(null);
  const [cities, setCities] = useState<LookupResult["cities"]>([]);
  const [fallback, setFallback] = useState<LookupResult["fallback"]>("off");
  const [policy, setPolicy] = useState<{ provider: string; reverse: string; basemap: string }>();
  const lookupAbort = useRef<AbortController | null>(null);
  useEffect(() => () => lookupAbort.current?.abort(), []);
  const panelVisible = searchOpen || !location;
  useEffect(() => {
    if (!panelVisible) return;
    const controller = new AbortController();
    void publicApiFetch<{ provider: string; reverse: string; basemap: string }>(
      "/maps/lookup?kind=policy",
      {
        signal: controller.signal,
        cache: "no-store",
      },
    )
      .then(setPolicy)
      .catch(() => {});
    return () => controller.abort();
  }, [panelVisible]);
  const [date, setDate] = useState(""),
    [phase, setPhase] = useState<"sunrise" | "sunset">("sunset"),
    [reload, setReload] = useState(0);
  const [group, setGroup] = useState<HourlyColumnGroup>("common");
  const [skyHour, setSkyHour] = useState<string>();
  const [skyJump, setSkyJump] = useState<{ time: string }>();
  const [layer, setLayer] = useState<"cloud" | "sunset">("cloud");
  const [mapPanel, setMapPanel] = useState<"forecast" | "places">("forecast");
  const [notice, setNotice] = useState("");
  const searchRequest = useRef(0);
  const searchInput = useRef<HTMLInputElement>(null);
  const locationButton = useRef<HTMLButtonElement>(null);
  const choice = useRef<ViewChoice>({});
  const [now, setNow] = useState(0);
  const [automatic, setAutomatic] = useState(true);
  const refreshAt = useRef(0);
  const lastReload = useRef(0);
  const mapArea = useRef<HTMLDivElement>(null);
  const [showPosition, setShowPosition] = useState(false);
  const selectedTab = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const tab = selectedTab.current;
    if (tab?.parentElement && tab.parentElement.scrollWidth > tab.parentElement.clientWidth) {
      const track = tab.parentElement;
      track.scrollLeft =
        tab.getBoundingClientRect().left -
        track.getBoundingClientRect().left +
        track.scrollLeft -
        (track.clientWidth - tab.offsetWidth) / 2;
    }
  }, [date, result]);
  const shareDocument = useMemo(
    () =>
      result
        ? {
            ...buildShareDocument(result, buildPhotographyOutlook(result)),
            siteName: siteSettings.name,
          }
        : null,
    [result, siteSettings.name],
  );
  const report = location
    ? buildForecastUrlFromSelectedLocation(location, horizon, targets[view], {
        timezone: result?.calendarBasis.timezone ?? siteSettings.timezone,
      })
    : "";
  function setSelection(day: string, p: Phase) {
    choice.current = { date: day, phase: p, automatic: false };
    setAutomatic(false);
    setDate(day);
    setPhase(p);
  }
  function selectDate(day: string) {
    choice.current = { date: day, automatic: false };
    setAutomatic(false);
    setDate(day);
  }
  function changeRange(next: ForecastHorizon) {
    setResult(null);
    setError("");
    setHorizon(next);
  }
  function openPanel(panel: "places" | "forecast") {
    setMapPanel(panel);
    requestAnimationFrame(() => {
      const target = mapArea.current?.querySelector<HTMLElement>(
        panel === "places" ? ".pw-place-list" : ".pw-map-detail",
      );
      if (target && target.offsetHeight) {
        target.scrollIntoView({ block: "nearest" });
        target.focus({ preventScroll: true });
      }
    });
  }
  function clearLookup() {
    searchRequest.current++;
    lookupAbort.current?.abort();
    setFallback("off");
    setCities([]);
    setRetryArea(null);
    setShowDistant(false);
    inspect(null);
    setPlaces([]);
    setSearching(false);
    setSearchError("");
  }
  function closeSearch() {
    clearLookup();
    setPicker(null);
    setManual(false);
    setSearchOpen(false);
    locationButton.current?.focus({ preventScroll: true });
  }
  useEffect(() => {
    if (searchOpen) searchInput.current?.focus();
  }, [searchOpen]);
  useEffect(() => {
    if (!result || initialQuery) return;
    const tick = () => {
      if (document.visibilityState === "hidden") return;
      const time = Date.now();
      if (view === "sun" || view === "map") setNow(time);
      if (view === "sun" && choice.current.automatic) {
        const next = selectWindow(result, time);
        if (next.date && glowConditions(result, next.date, next.phase, time).availability) {
          setDate(next.date);
          setPhase(next.phase);
        }
      }
      if (!busy && navigator.onLine !== false && time >= refreshAt.current) {
        setReload((value) => value + 1);
      }
    };
    const timer = setInterval(tick, 30000);
    document.addEventListener("visibilitychange", tick);
    window.addEventListener("pageshow", tick);
    window.addEventListener("online", tick);
    window.addEventListener("focus", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
      window.removeEventListener("pageshow", tick);
      window.removeEventListener("online", tick);
      window.removeEventListener("focus", tick);
    };
  }, [result, view, busy, initialQuery]);
  useEffect(() => {
    if (!loaded || initialQuery || !location) return;
    const params = new URLSearchParams();
    params.set("pwRange", horizon);
    const selectedDate = result ? date : choice.current.date;
    const selectedPhase = result && view === "sun" ? phase : choice.current.phase;
    if (selectedDate) params.set("pwDay", selectedDate);
    if (selectedPhase) params.set("pwPhase", selectedPhase);
    if (automatic) params.set("pwAuto", "1");
    if (result && date) {
      const url = new URL(window.location.href);
      for (const name of ["pwRange", "pwDay", "pwPhase", "pwAuto"]) {
        const value = params.get(name);
        if (value) url.searchParams.set(name, value);
        else url.searchParams.delete(name);
      }
      if (window.location.href !== url.href) window.history.replaceState(null, "", url.href);
    }
    try {
      params.set("place", locationKey(location));
      sessionStorage.setItem(sessionViewKey, params.toString());
    } catch {
      /* URL and recent locations still work without session storage. */
    }
  }, [date, horizon, initialQuery, loaded, phase, result, view, automatic, location]);
  useEffect(() => {
    let saved = emptyLibrary;
    try {
      const stored = localStorage.getItem(freeStorageKey);
      saved = parseLocalLibrary(stored);
      if (
        stored &&
        /"(?:amap|tianditu)"/.test(stored) &&
        (saved.recent.length || saved.favorites.length)
      ) {
        localStorage.setItem(freeStorageKey, JSON.stringify(saved));
      }
    } catch {
      /* Storage may be disabled by the browser. */
    }
    setLibrary(saved);
    if (view === "map" && window.location.hash === "#refine") {
      try {
        const target = parseRecentSelectedLocation(sessionStorage.getItem(refineKey));
        sessionStorage.removeItem(refineKey);
        if (
          target &&
          Math.abs(target.latitudeWgs84) <= 85 &&
          Math.abs(target.longitudeWgs84) <= 180
        )
          setRefine(target);
      } catch {
        /* The existing map remains usable with storage disabled. */
      }
    }
    if (!initialQuery) {
      let session = new URLSearchParams();
      try {
        session = new URLSearchParams(sessionStorage.getItem(sessionViewKey) ?? "");
      } catch {
        /* Private browsing */
      }
      const place = saved.recent.find((p) => locationKey(p) === session.get("place"));
      const restored = restoreChoice(
        new URLSearchParams(window.location.search),
        place ? session : new URLSearchParams(),
      );
      choice.current = restored;
      setAutomatic(restored.automatic);
      setHorizon(restored.horizon ?? "72h");
      setLocation(place ?? saved.recent[0] ?? null);
    }
    setLoaded(true);
  }, [initialQuery, view]);
  function refinePosition(point: SelectedLocation) {
    if (view === "map") {
      closeSearch();
      setRefine({ ...point });
      return;
    }
    try {
      sessionStorage.setItem(refineKey, JSON.stringify(coordinateOnly(point)));
      window.location.assign("/map#refine");
    } catch {
      setSearchError("无法跨页传递机位，请打开地点地图后使用坐标查询。");
    }
  }
  function persist(next: LocalWeatherLibrary) {
    const positions = {
      recent: next.recent.map(coordinateOnly),
      favorites: next.favorites.map(coordinateOnly),
    };
    setLibrary(positions);
    try {
      localStorage.setItem(freeStorageKey, JSON.stringify(positions));
      setNotice("");
    } catch {
      setNotice("浏览器未允许保存，收藏仅在当前页面有效。");
    }
  }
  function choose(next: SelectedLocation) {
    setCandidate(null);
    clearLookup();
    setPicker(null);
    setArea("");
    setSearchOpen(false);
    if (next !== location) {
      setResult(null);
      setError("");
      // A manually selected day is shared when comparing stations. The
      // forecast application below validates it against the new coverage.
      if (location) {
        choice.current = choiceForStation(choice.current);
        setAutomatic(!!choice.current.automatic);
        setDate(choice.current.date ?? "");
      }
      setLocation(next);
    }
    setShowPosition(false);
    if (view === "map") openPanel("forecast");
    if (searchOpen && view !== "map") requestAnimationFrame(() => locationButton.current?.focus());
    persist(addRecent(library, next));
    setSearch("");
    setManual(false);
  }
  useEffect(() => {
    if (!loaded || !location) return;
    const controller = new AbortController();
    const forceRefresh = lastReload.current !== reload;
    lastReload.current = reload;
    setError("");
    const query = buildForecastRequestPayload(coordinateOnly(location), horizon, targets[view], {
      timezone: siteSettings.timezone,
    });
    const apply = (data: ForecastCalculationResult, expiresAt: number) => {
      if (controller.signal.aborted) return;
      if (data.isMock || data.weatherDataMode !== "real")
        throw new Error("气象服务尚未返回真实数据，请稍后重试。");
      const time = Date.now();
      refreshAt.current = expiresAt;
      setResult(data);
      setNow(time);
      const preferred = choice.current;
      const valid = preferred.date && data.targetDates.includes(preferred.date);
      const follow = preferred.automatic ?? !preferred.date;
      const auto = Boolean(follow || (preferred.date && !valid));
      const selected =
        view === "sun"
          ? selectWindow(data, time, { ...preferred, automatic: auto })
          : { date: valid ? preferred.date! : data.targetDates[0] ?? "", phase: preferred.phase };
      if (view === "map" && !valid && auto) {
        const upcoming = data.cloudSeaAnalysis.dailyCloudSea.find(
          (d) => data.targetDates.includes(d.date) && Date.parse(d.bestWindow.endTime) > time,
        );
        if (upcoming) selected.date = upcoming.date;
      }
      choice.current = { ...selected, automatic: auto };
      setAutomatic(auto);
      setDate(selected.date);
      if (selected.phase) setPhase(selected.phase);
    };
    const cached = forceRefresh ? null : freshForecast(query);
    if (cached && !cached.result.isMock && cached.result.weatherDataMode === "real") {
      apply(cached.result, cached.expiresAt);
      setBusy(false);
      return () => controller.abort();
    }
    setBusy(true);
    requestForecastCalculation(query, {
      signal: controller.signal,
      forceRefresh,
      allowStaleFallback: false,
    })
      .then((data) => apply(data, Date.now() + defaultSuccessCacheTtlMs))
      .catch((cause) => {
        if (!controller.signal.aborted) {
          if (forceRefresh && Date.now() >= refreshAt.current) {
            setResult(
              (previous) =>
                previous && {
                  ...previous,
                  weatherDataFreshness: "stale",
                  weatherEvidenceStatus: "stale",
                  weatherEvidenceReasonZh: "这份预报已过期，更新后再判断拍摄条件。",
                },
            );
          }
          refreshAt.current = Date.now() + defaultSuccessCacheTtlMs;
          setError(cause instanceof Error ? cause.message : "预报暂时不可用，请重试。");
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [location, horizon, view, loaded, reload, siteSettings.timezone]);
  const refreshForecast = () => {
    setBusy(true);
    void refreshSiteSettings();
    setReload((value) => value + 1);
  };
  const timezone = result?.calendarBasis.timezone ?? siteSettings.timezone;
  const dates = result?.targetDates ?? [];
  const rows = useMemo(
    () => (result ? hoursForDate(result, date, view === "stars") : []),
    [result, date, view],
  );
  useEffect(() => {
    setSkyJump(undefined);
    setSkyHour(undefined);
  }, [date, location, result]);
  const available = Boolean(result && scoreAvailable(result));
  const mountain = useMountain(view === "map" ? location : null, reload);
  const address = useNearbyTitle(view === "map" ? location : null);
  const nearby = address?.title;
  const shortName = shortNearbyTitle(nearby);
  const title = shortName ?? location?.name;
  const scene = location
    ? sceneContext(location, stationTerrain(mountain.terrain?.local), nearby)
    : undefined;
  const [fieldTime, setFieldTime] = useState<string>();
  const daily =
    view === "map"
      ? result?.cloudSeaAnalysis.dailyCloudSea.find((d) => d.date === date)
      : undefined;

  const initialTime =
    view === "map" && daily
      ? (Date.parse(daily.bestWindow.startTime) + Date.parse(daily.bestWindow.endTime)) / 2
      : now;
  const [moments, updateMoments] = useState<ReadonlyMap<string, MapMoment>>(() => new Map());
  const momentId = location
    ? momentKey(location.latitudeWgs84, location.longitudeWgs84, date, timezone)
    : "";
  const moment = moments.get(momentId);
  const saveMoment = (patch: MapMoment) =>
    updateMoments((prev) => rememberMoment(prev, momentId, patch));
  const chosen = rows.findIndex((r) => r.time === (view === "map" ? moment?.hour : fieldTime));
  const hourIndex =
    chosen >= 0
      ? chosen
      : rows.reduce(
          (best, r, i) =>
            Math.abs(Date.parse(r.time) - initialTime) <
            Math.abs(Date.parse(rows[best]!.time) - initialTime)
              ? i
              : best,
          0,
        );
  const selectHour = (i: number) => {
    const time = rows[i]?.time;
    if (view === "map") {
      if (time) saveMoment(selectWeatherHour(time));
    } else setFieldTime(time);
  };
  const favored = Boolean(
    location && library.favorites.some((item) => locationKey(item) === locationKey(location)),
  );
  const mapPlaces = useMemo(() => {
    const all = [
      ...(location ? [location] : []),
      ...library.favorites,
      ...library.recent,
      ...presetLocations,
    ];
    return all
      .filter((item, i) => all.findIndex((other) => locationKey(other) === locationKey(item)) === i)
      .slice(0, 12);
  }, [location, library]);
  // Compare already queried locations without sending other saved coordinates.
  const mapScores = useMemo(() => {
    const scores = new Map<string, number>();
    if (view !== "map" || !location || !result) return scores;
    for (const place of mapPlaces) {
      const key = locationKey(place);
      const forecast =
        key === locationKey(location)
          ? result
          : freshForecast(
              buildForecastRequestPayload(coordinateOnly(place), horizon, targets.map, {
                timezone: siteSettings.timezone,
              }),
            )?.result;
      if (!forecast || !scoreAvailable(forecast)) continue;
      const day = forecast.cloudSeaAnalysis.dailyCloudSea.find((d) => d.date === date);
      const value =
        layer === "cloud"
          ? day?.shootableScore ?? day?.opportunityScore
          : glowScore(forecast, date, "sunset");
      if (value != null) scores.set(key, value);
    }
    return scores;
  }, [mapPlaces, location, result, date, horizon, view, layer, siteSettings.timezone]);
  const matches = search.trim()
    ? [...library.favorites, ...library.recent, ...presetLocations]
        .filter(
          (p, i, all) =>
            p.name.includes(search.trim()) &&
            all.findIndex((item) => locationKey(item) === locationKey(p)) === i,
        )
        .slice(0, 5)
    : [];
  async function runSearch(backup = false, retry?: { code: string; name: string }) {
    const scope = backup ? "" : retry?.code ?? area;
    const query = search.trim();
    clearLookup();
    setPicker(null);
    setManual(false);
    if (query.length < 2) {
      setSearchError("请输入至少两个字，或使用坐标查询。");
      return;
    }
    setRetryArea(retry ?? null);
    const request = searchRequest.current;
    const controller = new AbortController();
    lookupAbort.current = controller;
    setSearching(true);
    try {
      const nearby = scope === "near" && location;
      const response = await searchLocations(query, {
        signal: controller.signal,
        fallback: backup,
        area: scope && scope !== "near" ? scope : undefined,
        near: nearby
          ? { latitude: nearby.latitudeWgs84, longitude: nearby.longitudeWgs84 }
          : undefined,
      });
      if (request !== searchRequest.current) return;
      setPlaces(response.results);
      setFallback(response.fallback);
      setCities(response.cities);
      if (response.problem) setSearchError(response.problem);
      else if (!response.results.length && !response.cities.length)
        setSearchError("在线搜索未命中，可试试机位库、简短地名或地图选点。");
    } catch {
      if (request === searchRequest.current)
        setSearchError("地点搜索暂时不可用，可选择下方地点或使用坐标查询。");
    } finally {
      if (request === searchRequest.current) setSearching(false);
    }
  }
  function locate() {
    setPicker(null);
    setManual(false);
    if (!navigator.geolocation) {
      setSearchError("浏览器不支持定位，请使用坐标查询。");
      return;
    }
    clearLookup();
    const request = searchRequest.current;
    setSearching(true);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        if (request !== searchRequest.current) return;
        setSearching(false);
        inspect({
          ...selectedLocationFromBrowserGeolocation({
            latitudeWgs84: position.coords.latitude,
            longitudeWgs84: position.coords.longitude,
          }),
          coordinateSource:
            "浏览器定位 · WGS84 · 精度约 " +
            Math.ceil(position.coords.accuracy) +
            " m" +
            (position.coords.accuracy > 100 ? "，建议放大地图复核" : ""),
        });
      },
      () => {
        if (request !== searchRequest.current) return;
        setSearching(false);
        setSearchError("未获得定位权限或定位失败，可使用坐标查询。");
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 },
    );
  }
  const clusters = useMemo(
    () => groupPlaces(search.trim(), places, anchor ?? undefined),
    [places, search, anchor],
  );
  const suggested =
    anchor &&
    !area &&
    !retryArea &&
    places[0]?.source === "tianditu" &&
    places.every((p) => commercial(p) || distanceMeters(anchor, p) > 30000)
      ? provinces.find((p) => p.name === anchor.province)
      : undefined;
  const placeButton = (place: SearchPlace) => (
    <button
      key={place.id}
      type="button"
      onClick={() => inspect(selectedLocationFromSearchResult(place))}
    >
      <strong>
        {place.name}
        {commercial(place) ? " · 商户参考" : ""}
      </strong>
      <span>{placeAddress(place)}</span>
      {anchor && <small>距机位库参考点 {distanceLabel(anchor, place)}</small>}
      <small>
        {location && "距当前机位 " + distanceLabel(location, place) + " · "}
        {place.locationType === "area" && "区域中心 · "}
        {place.latitudeWgs84.toFixed(5)}, {place.longitudeWgs84.toFixed(5)} ·{" "}
        {selectedLocationFromSearchResult(place).coordinateSource}
      </small>
    </button>
  );
  const controls = location && (
    <>
      <div className="pw-locationbar">
        <button
          type="button"
          className="pw-location pw-location-toggle"
          ref={locationButton}
          aria-label={
            candidate
              ? "更换地点，待确认" + candidate.name
              : "更换地点，当前" +
                title +
                (location.originalSource === "local_preset" ? "，示例机位" : "")
          }
          aria-expanded={searchOpen}
          onClick={() => (searchOpen ? closeSearch() : setSearchOpen(true))}
        >
          <WeatherGlyph name="pin" />
          <span className="ridge-name">
            <strong>
              <span>{candidate?.name ?? title}</span>
              <span className="pw-change-label">⌄</span>
            </strong>
            {candidate ? (
              <small>待确认机位</small>
            ) : (
              location.originalSource === "local_preset" && <small>示例机位</small>
            )}
          </span>
        </button>
        {view === "sun" && result && (
          <PhaseSwitch phase={phase} onChange={(p) => setSelection(date, p)} />
        )}
        {!candidate && (
          <div className="pw-location-actions">
            <button
              className="pw-iconbutton pw-favorite"
              type="button"
              aria-label={favored ? "取消收藏当前地点" : "收藏当前地点"}
              aria-pressed={favored}
              onClick={() => persist(toggleFavorite(library, location))}
            >
              <WeatherGlyph name="star" />
              <span>{favored ? "已收藏" : "收藏"}</span>
            </button>
          </div>
        )}
      </div>
    </>
  );
  const position = location && (
    <div className="ridge-position">
      <button
        type="button"
        aria-expanded={showPosition}
        onClick={() => setShowPosition(!showPosition)}
      >
        {showPosition ? "收起坐标" : "机位坐标"} {showPosition ? "⌃" : "⌄"}
      </button>
      <select
        aria-label="预报范围"
        value={horizon}
        onChange={(event) => changeRange(event.target.value as ForecastHorizon)}
      >
        <RangeOptions />
      </select>
      {showPosition && (
        <p>
          {nearby ?? title} · WGS84 纬度 {location.latitudeWgs84.toFixed(5)}° 经度{" "}
          {location.longitudeWgs84.toFixed(5)}° · {location.coordinateSource}
          {result && (
            <>
              {" "}
              ·{" "}
              {result.terrainSummary.elevationMeters == null
                ? "海拔待确认"
                : "海拔 " + n(result.terrainSummary.elevationMeters, " m")}{" "}
              ·{" "}
              {result.terrainSummary.regionalEvidence?.datasetName &&
              result.terrainSummary.regionalEvidence.source === "dem"
                ? result.terrainSummary.regionalEvidence.datasetName
                : result.terrainSummary.dataSourceLabelZh}
            </>
          )}
          {favored ? " · 已收藏" : ""}
        </p>
      )}
      {showPosition && <TerrainCheck key={location.id} point={location} />}
    </div>
  );
  const status = (
    <>
      {result && !candidate && (view === "sun" || !available) && <DataStatus result={result} />}
      {!searchOpen && (view === "sun" || !result) && position}
    </>
  );
  return (
    <main
      className={
        "pw-content pw-workbench view-" +
        view +
        (location ? " has-place" : " no-place") +
        (result ? " has-data" : "") +
        (searchOpen ? " searching" : "")
      }
    >
      <section
        className="pw-query"
        aria-label="地点查询"
        hidden={Boolean(location && !searchOpen)}
        onKeyDown={(e) => {
          if (e.key === "Escape" && location) closeSearch();
        }}
      >
        {!location && (
          <div className="ridge-welcome">
            <h1>{headings[view][1]}</h1>
            <p>{view === "sun" ? "选好机位，看拍摄时段和太阳方位" : headings[view][0]}</p>
          </div>
        )}
        <form
          className="pw-searchline"
          onSubmit={(event) => {
            event.preventDefault();
            if (picker === "library") {
              searchInput.current?.blur();
              event.currentTarget.parentElement
                ?.querySelector(".pw-library")
                ?.scrollIntoView({ block: "nearest" });
              return;
            }
            void runSearch();
          }}
        >
          <WeatherGlyph name="pin" />
          <input
            ref={searchInput}
            type="search"
            name="place"
            enterKeyHint="search"
            autoComplete="off"
            aria-label="搜索城市或地点"
            value={search}
            onChange={(event) => {
              clearLookup();
              if (picker === "import") setPicker(null);
              setManual(false);
              setSearch(event.target.value);
            }}
            placeholder={picker === "library" ? "筛选库内地名或机位" : "搜索城市或地点"}
            maxLength={80}
          />
          <button
            type="button"
            className="pw-iconbutton"
            onClick={locate}
            disabled={searching}
            aria-label="使用当前位置"
            title="使用当前位置"
          >
            <WeatherGlyph name="locate" />
          </button>
          <button className="pw-searchbutton" disabled={searching}>
            {searching ? "查找中…" : picker === "library" ? "筛选" : "查询"}
          </button>
        </form>
        <div className="pw-pickertools">
          <button
            type="button"
            aria-pressed={picker === "library"}
            onClick={() => {
              clearLookup();
              setManual(false);
              setPicker(picker === "library" ? null : "library");
            }}
          >
            机位库
          </button>
          <button
            type="button"
            aria-pressed={picker === "import"}
            onClick={() => {
              clearLookup();
              setManual(false);
              setPicker(picker === "import" ? null : "import");
            }}
          >
            导入机位
          </button>
          <button
            type="button"
            onClick={() => {
              clearLookup();
              setPicker(null);
              setManual(!manual);
            }}
            aria-expanded={manual}
          >
            坐标查询
          </button>
        </div>
        <div className="pw-query-options">
          {!location && (
            <label>
              预报范围{" "}
              <select
                aria-label="预报范围"
                value={horizon}
                onChange={(e) => setHorizon(e.target.value as ForecastHorizon)}
              >
                <RangeOptions />
              </select>
            </label>
          )}
          {view !== "map" && <Link href="/map">地点地图</Link>}
          {location && (
            <button type="button" onClick={closeSearch}>
              收起查询
            </button>
          )}
        </div>
        {!picker && !manual && policy?.provider === "tdt_browser" && (
          <div className="pw-scope">
            <label>
              天地图范围{" "}
              <select
                value={area}
                onChange={(e) => {
                  clearLookup();
                  setArea(e.target.value);
                }}
              >
                <option value="">全国</option>
                {location && <option value="near">当前机位周边 10 km</option>}
                {provinces.map((p) => (
                  <option value={p.code} key={p.code}>
                    {p.name}
                  </option>
                ))}
                {area && area !== "near" && !provinces.some((p) => p.code === area) && (
                  <option value={area}>
                    {cities.find((c) => c.code === area)?.name || "指定地区"}
                  </option>
                )}
              </select>
            </label>
            {area && (
              <button
                type="button"
                onClick={() => {
                  clearLookup();
                  setArea("");
                }}
              >
                恢复全国
              </button>
            )}
            <span>
              {area === "near"
                ? "查询时发送当前机位坐标"
                : area
                  ? "已固定地区"
                  : "浏览器直连天地图"}
            </span>
          </div>
        )}
        {picker === "import" && (
          <PointImportPanel
            inspect={(p) => {
              clearLookup();
              inspect(p);
            }}
          />
        )}
        {manual && (
          <CoordinateForm
            inspect={(p) => {
              clearLookup();
              inspect(p);
            }}
          />
        )}
        {preview && (
          <InspectPosition
            key={preview.id}
            point={preview}
            onScene={(scene) => inspect({ ...preview, scene, sceneLocked: true })}
            reverse={!!policy && policy.reverse !== "off"}
            confirm={() => choose(preview)}
            refine={
              policy?.basemap === "off" || Math.abs(preview.latitudeWgs84) > 85
                ? undefined
                : () => refinePosition(preview)
            }
            cancel={() => inspect(null)}
          />
        )}
        {!manual && !picker && !!matches.length && (
          <div className="pw-scope">
            <span>我的机位与示例</span>
            {matches.map((p) => (
              <button key={locationKey(p)} type="button" onClick={() => inspect(p)}>
                {p.name}
                {presetLocations.includes(p) ? " · 示例" : ""}
              </button>
            ))}
          </div>
        )}
        {panelVisible &&
          !manual &&
          picker !== "import" &&
          (picker === "library" || search.trim().length >= 2) && (
            <SpotPicker
              onAnchor={setAnchor}
              onFilterChange={() => inspect(null)}
              key={picker ?? "suggest"}
              keyword={search.trim()}
              area={area}
              location={location}
              browse={picker === "library"}
              onPick={(p) => {
                if (searching) clearLookup();
                inspect(p);
              }}
              onBrowse={() => {
                clearLookup();
                setPicker("library");
              }}
            />
          )}
        {!!cities.length && (
          <div className="pw-scope">
            <span>按地区查找</span>
            {cities.map((c) => (
              <button
                key={c.code}
                type="button"
                onClick={() => {
                  void runSearch(false, c);
                }}
              >
                {c.name}
              </button>
            ))}
          </div>
        )}
        {retryArea && (
          <div className="pw-scope">
            <span role="status">本次在线查询限定{retryArea.name}，下次按上方范围搜索</span>
            <button type="button" disabled={searching} onClick={() => void runSearch()}>
              恢复原范围再查
            </button>
          </div>
        )}
        {searchError && (
          <p className="pw-error" role="alert">
            {searchError}
          </p>
        )}
        {fallback !== "off" && (
          <div className="pw-scope">
            <button type="button" onClick={() => void runSearch(true)}>
              用{fallback === "amap" ? "高德" : " Open-Meteo "}再查
            </button>
            <span>仅发送关键词，不限地区</span>
          </div>
        )}
        {places.some((p) => p.source === "amap" || p.source === "tianditu") && (
          <p className="field-note">
            地点来自{places[0]?.source === "amap" ? "高德地图" : "天地图"}
            。最近与收藏仅保留所选机位坐标。景区搜索结果可能位于入口，请核对实际拍摄点。
          </p>
        )}
        {places.length > 0 && places.every((p) => commercial(p)) && (
          <p role="status" className="pw-mismatch">
            在线结果均疑似商户。建议使用机位库或在地图上确认实际拍摄位置。
          </p>
        )}
        {suggested && (
          <div className="pw-scope">
            <span>在线结果可能是异地同名地点</span>
            <button
              type="button"
              onClick={() => {
                void runSearch(false, suggested);
              }}
            >
              限定{suggested.name}再查
            </button>
          </div>
        )}
        {suggested && (
          <button
            type="button"
            className="pw-scope"
            aria-expanded={showDistant}
            onClick={() => setShowDistant(!showDistant)}
          >
            {showDistant ? "收起" : "展开"}异地或商户结果（{places.length}）
          </button>
        )}
        {places.length > 0 && (!suggested || showDistant) && (
          <ul className="pw-searchresults">
            {clusters.map(({ primary, others, spread }) => (
              <li key={primary.id}>
                {placeButton(primary)}
                {!!others.length && (
                  <details className="pw-cluster">
                    <summary>
                      {spread ? "同名不同位置" : "相邻结果"} · 另有 {others.length} 处
                    </summary>
                    {others.map(placeButton)}
                  </details>
                )}
              </li>
            ))}
          </ul>
        )}
        <div className="pw-quickplaces">
          <span>{library.recent.length ? "最近" : "示例机位"}</span>
          {(library.recent.length ? library.recent : presetLocations).slice(0, 4).map((item) => (
            <button type="button" key={locationKey(item)} onClick={() => choose(item)}>
              {item.name}
              {!library.recent.length && (
                <small>
                  {item.province} · {item.city}
                </small>
              )}
            </button>
          ))}
        </div>
        {!library.recent.length && (
          <p className="pw-muted-note">示例坐标仅供参考，预报按所选坐标获取。收藏保存在本机。</p>
        )}
        {library.favorites.length > 0 && (
          <div className="pw-quickplaces">
            <span>本机收藏</span>
            {library.favorites.map((item) => (
              <button type="button" key={locationKey(item)} onClick={() => choose(item)}>
                ☆ {item.name}
              </button>
            ))}
          </div>
        )}
      </section>
      {(!result || view !== "sun") && controls}
      {searchOpen && !candidate && position}
      {notice && (
        <p role="status" className="pw-muted-note">
          {notice}
        </p>
      )}
      {location && view !== "sun" && (
        <div className="pw-pageheading">
          <div>
            <p className="pw-eyebrow">{headings[view][0]}</p>
            <h1>{headings[view][1]}</h1>
          </div>
          {result && !candidate && (
            <div className="pw-date-tabs" aria-label="预报日期">
              {dates.map((day) => (
                <button
                  type="button"
                  key={day}
                  ref={day === date ? selectedTab : undefined}
                  aria-pressed={day === date}
                  onClick={() => selectDate(day)}
                >
                  {day.slice(5).replace("-", "/")}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      {location && !candidate && (!result || view !== "sun") && status}
      {!candidate && !searchOpen && result && Boolean(result.weatherAlerts?.length) && (
        <CoordinateAlerts key={location?.id} result={result} />
      )}
      {busy && !candidate && result && (
        <span className="pw-refresh-note" role="status">
          正在更新预报…
        </span>
      )}
      {busy && !result && view !== "map" && (
        <section className="pw-forecast-loading" role="status" aria-busy="true">
          <span>正在获取{location?.name}的预报…</span>
          <div aria-hidden="true">
            <i />
            <i />
            <i />
          </div>
        </section>
      )}
      {error && !candidate && (
        <section className="pw-panel pw-error" role="alert">
          <h2>{result ? "更新失败，以下为上次预报" : "暂时没能获取这次预报"}</h2>
          <p>{error}</p>
          <button type="button" className="pw-softbutton" onClick={() => void refreshForecast()}>
            重新获取
          </button>
        </section>
      )}
      {view === "map" && (
        <>
          <div className="pw-map-options">
            {" "}
            <div className="pw-map-layers">
              <span>查看条件</span>
              <button
                type="button"
                aria-pressed={layer === "cloud"}
                onClick={() => setLayer("cloud")}
              >
                云海
              </button>
              <button
                type="button"
                aria-pressed={layer === "sunset"}
                onClick={() => setLayer("sunset")}
              >
                晚霞
              </button>
            </div>
            <div className="pw-map-panel-tabs" aria-label="地图信息面板">
              <button
                type="button"
                aria-pressed={mapPanel === "forecast"}
                onClick={() => openPanel("forecast")}
              >
                拍摄预报
              </button>
              <button
                type="button"
                aria-pressed={mapPanel === "places"}
                onClick={() => openPanel("places")}
              >
                地点列表 ({mapPlaces.length})
              </button>
            </div>
          </div>
          <div ref={mapArea} className={`pw-map-layout pw-live-map-layout show-${mapPanel}`}>
            <aside tabIndex={-1} className="pw-panel pw-place-list">
              <h3>地点列表</h3>
              <p>收藏、最近查询与示例地点</p>
              {mapPlaces.map((item, index) => (
                <button
                  type="button"
                  className="pw-place"
                  key={locationKey(item)}
                  aria-pressed={Boolean(location && locationKey(location) === locationKey(item))}
                  onClick={() => choose(item)}
                >
                  <span>
                    <WeatherGlyph name="pin" />
                    <b>
                      {index + 1}. {item === location ? title : item.name}
                    </b>
                  </span>
                  <small>
                    {item.latitudeWgs84.toFixed(3)}, {item.longitudeWgs84.toFixed(3)}
                  </small>
                  <strong>
                    {candidate
                      ? "选择此处"
                      : location && locationKey(location) === locationKey(item)
                        ? "正在查看"
                        : mapScores.has(locationKey(item))
                          ? (layer === "cloud" ? "云海 " : "晚霞 ") +
                            mapScores.get(locationKey(item)) +
                            " 分"
                          : "点击获取预报"}
                  </strong>
                </button>
              ))}
            </aside>
            <CloudSeaMap
              studio={
                location && result && scene && mapPanel === "forecast"
                  ? {
                      mountain,
                      context: scene,
                      title,
                      address: nearby,
                      moment,
                      saveMoment,
                      result,
                      date,
                      rows,
                      index: hourIndex,
                      select: selectHour,
                      location,
                      cloud: layer === "cloud",
                    }
                  : undefined
              }
              pinTitle={shortName}
              pinProvider={address?.provider}
              places={mapPlaces}
              candidate={candidate}
              setCandidate={setCandidate}
              refine={refine}
              selected={location}
              onSelect={choose}
              onShowPlaces={() => openPanel("places")}
              scores={candidate ? undefined : mapScores}
              scoreLabel={
                result ? (layer === "cloud" ? "当日云海评分" : "当日晚霞评分") : undefined
              }
              relief={candidate ? undefined : mountain.relief}
            >
              {result && scene && layer === "cloud" && mapPanel === "forecast" && (
                <MountainPanel
                  key={date}
                  context={scene}
                  mountain={mountain}
                  result={result}
                  date={date}
                  rows={rows}
                  index={hourIndex}
                  select={selectHour}
                />
              )}
            </CloudSeaMap>
            {candidate ? (
              <aside className="pw-panel pw-map-detail pw-pending" aria-live="polite">
                <small>待确认机位 · WGS84</small>
                <h3>{candidate.name}</h3>
                <p>
                  {candidate.latitudeWgs84.toFixed(5)}°，{candidate.longitudeWgs84.toFixed(5)}°
                </p>
                <p>核对地形后点「查看此处预报」，获取此处的评分、云层和等高线。</p>
                {location && <small>取消后返回 {location.name}</small>}
              </aside>
            ) : result ? (
              <CloudDetail
                title={nearby ?? title}
                result={result}
                date={date}
                layer={layer}
                now={now}
              />
            ) : (
              <aside tabIndex={-1} className="pw-panel pw-map-detail">
                <h3>{busy ? "正在获取此处预报…" : "选择地点，查看预报"}</h3>
                <p>
                  {busy
                    ? "地图可以继续浏览，预报就绪后会显示在这里。"
                    : "在地图上点选位置，或从列表选择地点。"}
                </p>
              </aside>
            )}
          </div>
        </>
      )}

      {view === "stars" && location && ((result && date) || error) && (
        <SkyView
          key={locationKey(location) + date}
          result={result}
          location={location}
          date={date || weatherDateKey(new Date().toISOString(), timezone)}
          timezone={timezone}
          jump={skyJump}
          onHour={setSkyHour}
        />
      )}
      {result && view === "weather" && (
        <WeatherPanel
          key={date}
          rows={rows}
          date={date}
          result={result}
          index={hourIndex}
          select={selectHour}
        />
      )}
      {result && !candidate && view !== "sun" && available && <DataStatus result={result} />}
      {result && !candidate && view !== "sun" && !searchOpen && position}
      {result && !candidate && (
        <>
          {view === "sun" && (
            <>
              <GlowPanel
                controls={controls}
                status={status}
                report={report}
                date={date}
                result={result}
                now={now}
                phase={phase}
                onFollow={
                  automatic
                    ? undefined
                    : () => {
                        const next = selectWindow(result, Date.now());
                        choice.current = { ...next, automatic: true };
                        setAutomatic(true);
                        setDate(next.date);
                        setPhase(next.phase);
                      }
                }
                onSelect={setSelection}
              />
              <div className="pw-after-grid">
                <article className="pw-panel pw-night-teaser">
                  <div>
                    <div className="pw-overline">
                      <WeatherGlyph name="moon" />
                      {date.slice(5)} 夜间观星
                    </div>
                    <h3>
                      {available
                        ? result.astroAnalysis.dailyAstro.find((item) => item.date === date)
                            ?.recommendationLabel ?? "星空条件待确认"
                        : "星空条件待确认"}
                    </h3>
                    <p>{result.astroDataSourceLabelZh}</p>
                  </div>
                  <Link href="/astro" className="pw-softbutton">
                    查看星空详情 <WeatherGlyph name="arrow" />
                  </Link>
                </article>
                <CurrentWeather result={result} compact />
              </div>
            </>
          )}
          {view === "stars" && <StarDetails result={result} date={date} rows={rows} />}
          {view === "weather" && (
            <>
              <WeatherDaySummary rows={rows} date={date} />
              <div className="pw-weather-grid">
                <CurrentWeather result={result} />
                <DailyWeather result={result} />
              </div>
            </>
          )}
          <section className="pw-panel pw-professional">
            <div className="pw-sectiontitle">
              <h3>{view === "stars" ? "整晚气象详情" : "逐小时气象详情"}</h3>
              <label>
                指标{" "}
                <select
                  aria-label="小时指标组"
                  value={group}
                  onChange={(event) => setGroup(event.target.value as HourlyColumnGroup)}
                >
                  {hourlyColumnGroups.map((item) => (
                    <option key={item.value} value={item.value}>
                      {item.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {rows.length ? (
              <HourlyWeatherMatrix
                rows={rows}
                timezone={timezone}
                selectedTime={
                  view === "stars"
                    ? skyHour
                    : view === "weather" || view === "map"
                      ? rows[hourIndex]?.time
                      : undefined
                }
                onSelectTime={
                  view === "stars"
                    ? (time) => setSkyJump({ time })
                    : view === "map"
                      ? (time) => saveMoment(selectWeatherHour(time))
                      : view === "weather"
                        ? setFieldTime
                        : undefined
                }
                config={hourlyColumnVisibility(group)}
                temperatureLabel="温度"
                showRawTemperature={false}
              />
            ) : (
              <p>所选日期暂无逐小时预报。</p>
            )}
          </section>
          <div className="pw-report-actions">
            {shareDocument && <ReportShareButton document={shareDocument} />}
            {location && (
              <Link className="pw-softbutton" href={report}>
                完整分析报告（全时段） <WeatherGlyph name="arrow" />
              </Link>
            )}
            <button
              type="button"
              disabled={busy}
              className="pw-softbutton"
              onClick={() => void refreshForecast()}
            >
              更新预报
            </button>
          </div>
          <details className="pw-panel pw-source-details">
            <summary>数据来源与预报说明</summary>
            <p>{result.weatherNoticeZh}</p>
            <p>{result.astroDataSourceLabelZh}</p>
            <p>{result.terrainSummary.dataSourceLabelZh}</p>
            {result.weatherSourceSummaries.map((source, index) => (
              <p key={`${source.providerCode}:${index}`}>
                {source.providerLabelZh} ·{" "}
                {
                  {
                    available: "可用",
                    failed: "暂不可用",
                    fallback: "备用数据",
                    skipped: "未使用",
                  }[source.status]
                }{" "}
                · {source.messageZh}
              </p>
            ))}
            {result.weatherMissingDataNotes.map((text, index) => (
              <p key={index}>{text}</p>
            ))}
          </details>
          {!searchOpen && !error && !busy && <SupportEntry placement={view} />}
        </>
      )}
    </main>
  );
}

function CoordinateAlerts({ result }: { readonly result: ForecastCalculationResult }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!result.weatherAlerts?.length) return;
    const timer = window.setInterval(() => setNow(Date.now()), 30000);
    return () => window.clearInterval(timer);
  }, [result]);
  return (
    <div className="pw-coordinate-alerts">
      <WeatherAlerts result={result} asOf={now} />
    </div>
  );
}

function DataStatus({ result }: { readonly result: ForecastCalculationResult }) {
  const good = scoreAvailable(result);
  return (
    <div className={`pw-datastatus ${good ? "" : "pw-datawarning"}`} role="status">
      <span>{good ? "气象预报" : "资料不足 · 暂无评分"}</span>
      <span>
        {[
          ...new Set(
            result.weatherSourceSummaries
              .filter((source) => source.status === "available")
              .map((source) =>
                source.providerCode === "qweather"
                  ? "和风天气"
                  : source.providerCode === "open_meteo"
                    ? "Open-Meteo"
                    : source.providerLabelZh,
              ),
          ),
        ].join(" · ")}
      </span>
      <span>
        {weatherDateKey(result.generatedAt, result.calendarBasis.timezone)
          .slice(5)
          .replace("-", "/")}{" "}
        {localTime(result.generatedAt, result.calendarBasis.timezone)} 更新 ·{" "}
        {result.calendarBasis.timezone === "Asia/Shanghai"
          ? "北京时间"
          : result.calendarBasis.timezone}
      </span>
      {result.weatherDataFreshness === "stale" && <strong>缓存数据已过期，请谨慎参考</strong>}
      {!good && <p>{result.weatherEvidenceReasonZh ?? result.weatherNoticeZh}</p>}
      {!result.weatherAlerts?.length && <CoordinateAlerts result={result} />}
    </div>
  );
}

function CurrentWeather({
  result,
  compact = false,
}: {
  readonly result: ForecastCalculationResult;
  readonly compact?: boolean;
}) {
  const current = result.currentWeather,
    first = result.professionalHourlyData?.[0];
  const observationTime = current?.observedAt ?? first?.time;
  const temp = current?.temperature ?? first?.displayedTemperatureC,
    humidity = current?.humidity ?? first?.relativeHumidityPercent,
    wind = current?.windSpeed ?? first?.windSpeedMs;
  return (
    <article className={`pw-panel ${compact ? "pw-weather-teaser" : "pw-weather-now"}`}>
      <div className="pw-overline">
        {current?.dataKind === "observation" ? "当前观测" : "最近时次预报"}
      </div>
      <div className="pw-weather-big">
        <WeatherGlyph
          name={
            (current?.weatherTextZh ?? first?.weatherText ?? "").includes("晴") ? "sun" : "cloud"
          }
        />
        <strong>
          {n(temp)}
          <span>°C</span>
        </strong>
      </div>
      <h2>{current?.weatherTextZh ?? first?.weatherText ?? "天气资料"}</h2>
      <p>
        {observationTime && weatherDateKey(observationTime, result.calendarBasis.timezone)}{" "}
        {localTime(observationTime, result.calendarBasis.timezone)}
      </p>
      <div className="pw-weather-factors">
        <div>
          <WeatherGlyph name="cloud" />
          <span>湿度</span>
          <b>{n(humidity, "%")}</b>
        </div>
        <div>
          <WeatherGlyph name="wind" />
          <span>风速</span>
          <b>{n(wind, " m/s", 1)}</b>
        </div>
        {!compact && (
          <>
            <div>
              <WeatherGlyph name="map" />
              <span>能见度</span>
              <b>
                {n(
                  current?.visibility ??
                    (first?.visibilityMeters == null ? null : first.visibilityMeters / 1000),
                  " km",
                  1,
                )}
              </b>
            </div>
            <div>
              <WeatherGlyph name="cloud" />
              <span>降水概率</span>
              <b>{n(first?.precipitationProbabilityPercent, "%")}</b>
            </div>
          </>
        )}
      </div>
    </article>
  );
}

function StarDetails({
  result,
  date,
  rows,
}: {
  readonly result: ForecastCalculationResult;
  readonly date: string;
  readonly rows: readonly ProfessionalHourlyDataPoint[];
}) {
  const day = result.astroAnalysis.dailyAstro.find((item) => item.date === date),
    astro = result.astroSummaries.find((item) => item.date === date),
    tz = result.calendarBasis.timezone,
    window = scoreAvailable(result) ? day?.recommendedMilkyWayWindow : undefined,
    score = scoreAvailable(result) ? day?.starsScore : undefined;
  return (
    <>
      <div className="pw-star-hero">
        <article className="pw-panel pw-star-summary">
          <div className="pw-overline">
            <WeatherGlyph name="stars" />
            预报夜 · {date} 观星条件
          </div>
          <div className="pw-star-score">
            <strong>{n(score)}</strong>
            <span>
              /100
              <br />
              <b>{typeof score === "number" ? day?.recommendationLabel : "气象条件待确认"}</b>
            </span>
          </div>
          <h3>{day?.keyReason ?? "此日期暂无完整星空判断"}</h3>
          <p>{day?.riskNote}</p>
          <div className="pw-stargap">
            <WeatherGlyph name="clock" />
            <div>
              <span>推荐银河窗口</span>
              <strong>{window ? localWindow(window.start, window.end, tz) : "暂无推荐窗口"}</strong>
            </div>
          </div>
          <p className="pw-muted-note">
            银河拍摄还需考虑银河位置和月光；普通观星请参考下方黑夜时段。
          </p>
        </article>
        <article className="pw-panel pw-moon-panel">
          <div className="pw-sectiontitle">
            <h3>月光与黑夜</h3>
            <WeatherGlyph name="moon" />
          </div>
          <div className="pw-moon-row">
            <WeatherGlyph name="moon" style={{ width: 54, height: 54 }} />
            <div>
              <strong>{astro?.moonPhaseNameZh ?? "月相待计算"}</strong>
              <p>
                月面照明{" "}
                {n(astro?.moonIllumination == null ? null : astro.moonIllumination * 100, "%")}
              </p>
            </div>
          </div>
          {[
            ["天文暮光结束", astro?.astronomicalDusk],
            ["月落时间", nightEvent(result, date, "moonset")],
            ["天文晨光开始", nightEvent(result, date, "astronomicalDawn")],
          ].map(([label, time]) => (
            <div className="pw-pairline" key={label}>
              <span>{label}</span>
              <b>{nightTime(time, date, tz)}</b>
            </div>
          ))}
          <p className="pw-muted-note">{result.astroDataSourceLabelZh}</p>
        </article>
      </div>
      <article className="pw-panel pw-nightchart">
        <div className="pw-sectiontitle">
          <h3>这一晚的天文窗口</h3>
          <span>跨夜时间标注“次日”</span>
        </div>
        {[
          ["天文黑夜", day?.astronomicalNightWindow],
          ["无月 / 低月光", day?.moonlessNightWindow],
          ["银河拍摄", window],
        ].map(([label, raw]) => {
          const item = typeof raw === "object" ? raw : undefined;
          return (
            <div className="pw-pairline" key={String(label)}>
              <span>{String(label)}</span>
              <b>
                {item
                  ? `${weatherDateKey(item.start, tz) !== date ? "次日 " : ""}${localWindow(item.start, item.end, tz)}`
                  : "暂无可用窗口"}
              </b>
            </div>
          );
        })}
        <p className="pw-muted-note">
          {day?.moonlessNightWindow?.noteZh ?? "低月光窗口还需结合月亮高度与照明比例判断。"}
          {result.astroDataSourceLabelZh.includes("估算") &&
            " 当前为简化估算，窗口边界不代表精确月落时刻。"}
        </p>
      </article>
      <div className="pw-star-detail-grid">
        <article className="pw-panel">
          <h3>逐小时观测条件</h3>
          <p className="pw-muted-note">当日中午至次日中午，便于完整查看夜间变化。</p>
          <div className="pw-hourly-table">
            <table>
              <thead>
                <tr>
                  <th>时间</th>
                  <th>云量</th>
                  <th>温度</th>
                  <th>湿度</th>
                  <th>阵风</th>
                </tr>
              </thead>
              <tbody>
                {rows
                  .filter((_, i) => i % 2 === 0)
                  .map((row) => (
                    <tr key={row.time}>
                      <td>
                        {localTime(row.time, tz)}
                        {weatherDateKey(row.time, tz) !== date && <small>次日</small>}
                      </td>
                      <td>{n(row.cloudTotalPercent, "%")}</td>
                      <td>{n(row.displayedTemperatureC, "°")}</td>
                      <td>{n(row.relativeHumidityPercent, "%")}</td>
                      <td>{n(row.windGustMs, " m/s", 1)}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </article>
        <article className="pw-panel">
          <h3>评分与拍摄准备</h3>
          {[
            ["天气条件", day?.skyConditionScore],
            ["天文窗口", day?.astronomicalWindowScore],
            ["银河位置", day?.milkyWayGeometryScore],
          ].map(([label, value]) => (
            <div className="pw-factor" key={String(label)}>
              <span>{String(label)}</span>
              <b>{scoreAvailable(result) ? n(typeof value === "number" ? value : null) : "—"}</b>
              <div>
                <i
                  style={{
                    width: `${scoreAvailable(result) && typeof value === "number" ? Math.max(0, Math.min(100, value)) : 0}%`,
                  }}
                />
              </div>
            </div>
          ))}
          <p className="pw-muted-note">{day?.warmthAdviceZh}</p>
          {day?.gearAdviceZh.map((text, i) => (
            <p className="pw-muted-note" key={i}>
              {text}
            </p>
          ))}
          <p className="pw-muted-note">请另行确认当地光污染、山体遮挡和通行条件。</p>
        </article>
      </div>
    </>
  );
}

export function CloudDetail({
  title,
  result,
  date,
  layer,
  now = Date.now(),
}: {
  readonly now?: number;
  readonly title?: string;
  readonly result: ForecastCalculationResult;
  readonly date: string;
  readonly layer: "cloud" | "sunset";
}) {
  const sunsetData =
    layer === "sunset" && result.astroSummaries
      ? glowConditions(result, date, "sunset", now)
      : undefined;
  const day = result.cloudSeaAnalysis.dailyCloudSea.find((item) => item.date === date),
    glow = result.glowAnalysis.dailyGlow.find((item) => item.date === date),
    sunset = result.glowAnalysis.canonicalWindows.find(
      (item) => item.date === date && item.phase === "sunset",
    ),
    score = scoreAvailable(result)
      ? layer === "cloud"
        ? day?.shootableScore ?? day?.opportunityScore
        : glowScore(result, date, "sunset")
      : undefined;
  return (
    <aside tabIndex={-1} className="pw-panel pw-map-detail">
      <div className="pw-overline">
        <WeatherGlyph name="pin" />
        已选地点 · {date}
      </div>
      <h2>{title ?? result.place.name}</h2>
      <p>{layer === "cloud" ? day?.keyReason : sunsetData?.reason ?? glow?.keyReason}</p>
      <div className="pw-map-score">
        <strong>{n(score)}</strong>
        <span>
          /100
          <br />
          {layer === "cloud" ? "云海拍摄" : "晚霞观赏"}评分
        </span>
      </div>
      <span className="pw-pill">
        {typeof score === "number"
          ? layer === "cloud"
            ? day?.recommendationLabel
            : sunsetData?.verdict ?? sunset?.recommendationLabel
          : sunsetData?.verdict ?? "资料不足"}
      </span>
      <div className="pw-map-window">
        <span>最佳窗口</span>
        <strong>
          {layer === "cloud"
            ? localWindow(
                day?.bestWindow.startTime,
                day?.bestWindow.endTime,
                result.calendarBasis.timezone,
              )
            : localWindow(
                result.glowAnalysis.canonicalWindows.find(
                  (w) => w.date === date && w.phase === "sunset",
                )?.bestStartAt,
                result.glowAnalysis.canonicalWindows.find(
                  (w) => w.date === date && w.phase === "sunset",
                )?.bestEndAt,
                result.calendarBasis.timezone,
              )}
        </strong>
      </div>
      {layer === "cloud" && (
        <div className="pw-pairline">
          <span>白墙风险</span>
          <b>{scoreAvailable(result) ? n(day?.whiteoutRiskScore, " /100") : "—"}</b>
        </div>
      )}
      <p className="pw-muted-note">{layer === "cloud" ? day?.riskNote : glow?.riskNote}</p>
      <details className="pw-reason">
        <summary>形成条件与不确定性</summary>
        {(layer === "cloud"
          ? result.cloudSeaAnalysis.missingDataNotes
          : result.glowAnalysis.missingDataNotes
        ).map((text, i) => (
          <p key={i}>{text}</p>
        ))}
      </details>
      <Link href="/" className="pw-mainbutton">
        查看朝霞与晚霞
      </Link>
    </aside>
  );
}

function WeatherDaySummary({
  rows,
  date,
}: {
  readonly date: string;
  readonly rows: readonly ProfessionalHourlyDataPoint[];
}) {
  const data = summarizeWeatherHours(rows);
  return (
    <article className="pw-panel pw-hourstrip">
      <div className="pw-sectiontitle">
        <h3>{date.slice(5)} 气象摘要</h3>
        <span>
          {rows.length} 个时次 · 最大阵风 {n(data.maxGust, " m/s", 1)}
        </span>
      </div>
      <div className="pw-summary-grid">
        <div>
          <span>温度范围</span>
          <strong>
            {n(data.minTemperature, "°")}–{n(data.maxTemperature, "°")}
          </strong>
        </div>
        <div>
          <span>最大风速</span>
          <strong>{n(data.maxWind, " m/s", 1)}</strong>
        </div>
        <div>
          <span>最高小时降水概率</span>
          <strong>{n(data.maxProbability, "%")}</strong>
        </div>
        <div>
          <span>最低能见度</span>
          <strong>
            {n(data.minVisibility == null ? null : data.minVisibility / 1000, " km", 1)}
          </strong>
        </div>
      </div>
    </article>
  );
}
function DailyWeather({ result }: { readonly result: ForecastCalculationResult }) {
  const days = result.targetDates.map((date) => ({
    date,

    ...summarizeWeatherHours(hoursForDate(result, date)),
  }));
  const temps = days
    .flatMap((day) => [day.minTemperature, day.maxTemperature])
    .filter((value): value is number => value !== null);
  const low = Math.min(...temps) - 1,
    range = Math.max(...temps) + 1 - low;
  return (
    <article className="pw-panel pw-week">
      <h3>逐日天气</h3>
      {days.map((day) => (
        <div className="pw-weekrow" key={day.date}>
          <b>{day.date.slice(5)}</b>
          <WeatherGlyph name="cloud" />
          <span>{n(day.minTemperature, "°")}</span>
          <div>
            {day.minTemperature !== null && day.maxTemperature !== null && (
              <i
                style={{
                  left: `${(100 * (day.minTemperature - low)) / range}%`,
                  width: `${(100 * (day.maxTemperature - day.minTemperature)) / range}%`,
                }}
              />
            )}
          </div>
          <strong>{n(day.maxTemperature, "°")}</strong>
          <small>{n(day.maxProbability, "%")}</small>
        </div>
      ))}
      <p className="pw-muted-note">
        按所选范围内的小时数据汇总，首尾日期可能不足 24
        小时。右侧是小时降水概率最大值，不代表整日概率。
      </p>
    </article>
  );
}
