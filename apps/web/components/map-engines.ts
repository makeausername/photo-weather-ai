import { tiandituTiles, type PublicMapConfig } from "../lib/map-config";
import type { CircleMarker, LeafletMouseEvent } from "leaflet";
import type { SelectedLocation } from "./selected-location";
import { groupNearbyPins, locationFromMap, mapPoint } from "./map-locations";
import { locationKey } from "./free-weather-data";

import { wgs84ToGcj02 } from "@photo-weather/geo";
export type Relief = { source?: string; url: string; bounds: [number, number, number, number] };
export type MapLabels = {
  pin?: { key: string; title: string };
  scores?: ReadonlyMap<string, number>;
  relief?: Relief;
};
export type MapEngine = {
  decorate(labels: MapLabels): void;
  update(places: readonly SelectedLocation[], selected: SelectedLocation | null): void;
  focus(zoom?: number): void;
  project(latitude: number, longitude: number): { x: number; y: number };
  watchViewport(repaint: () => void): () => void;
  fit(): void;
  zoom(delta: number): void;
  interact(enabled: boolean): void;
  resize(): void;
  center(): SelectedLocation;
  refine(point: SelectedLocation): void;
  clearCandidate(): void;
  destroy(): void;
};
type Events = {
  aiming(): boolean;
  move(place: SelectedLocation): void;
  select(place: SelectedLocation): void;
  candidate(place: SelectedLocation): void;
  group(places: readonly SelectedLocation[]): void;
  status(error: string): void;
  tile?(failed: boolean): void;
};

function pinContent(number: string, active: boolean, title: string, score?: number) {
  const el = document.createElement("div");
  el.className = `pw-geo-pin${active ? " is-selected" : ""}`;
  el.textContent = number;
  if ((active || score != null) && number.indexOf("处") === -1 && number !== "＋") {
    el.classList.add("named");
    const label = document.createElement("span");
    label.textContent = title;
    el.replaceChildren(label);
    if (score != null) {
      const b = document.createElement("b");
      b.textContent = String(Math.round(score));
      el.append(b);
    }
  }
  el.title = title;
  return el;
}

export async function createOsmMap(
  container: HTMLElement,
  config: PublicMapConfig,
  events: Events,
): Promise<MapEngine> {
  const L = await import("leaflet");
  const map = L.map(container, {
    zoomControl: false,
    scrollWheelZoom: false,
    attributionControl: true,
    worldCopyJump: true,
    minZoom: 2,
    maxZoom: 18,
  }).setView([33.8, 111.6], 7);
  const credit = document.createElement("a");
  credit.href = config.tileAttributionUrl;
  credit.textContent = config.tileAttribution;
  credit.target = "_blank";
  credit.rel = "noopener noreferrer";
  const tdt = config.provider === "tianditu";
  const failedLayers = new Set<number>();
  const sources = tdt
    ? [tiandituTiles("vec", config.tdtKey!), tiandituTiles("cva", config.tdtKey!)]
    : [config.tileUrl];
  sources.forEach((url, index) => {
    const layer = L.tileLayer(url, {
      attribution: index === 0 ? credit.outerHTML : undefined,
      maxZoom: tdt ? 18 : 19,
      keepBuffer: 1,
      ...(tdt
        ? {
            subdomains: "01234567",
            updateWhenIdle: true,
            referrerPolicy: "strict-origin-when-cross-origin" as const,
          }
        : {}),
      ...(index === 1 ? { pane: "overlayPane", zIndex: 3 } : {}),
    });
    layer.on("loading", () => {
      failedLayers.delete(index);
    });
    layer.on("tileerror", () => {
      failedLayers.add(index);
      if (tdt) events.tile?.(true);
      events.status("部分底图或注记未加载，请重试或使用坐标查询。");
    });
    layer.on("tileload", () => {
      if (tdt) events.tile?.(false);
    });
    layer.on("load", () => {
      if (!failedLayers.size) events.status("");
    });
    layer.addTo(map);
  });
  const pins = L.layerGroup().addTo(map);
  let places: readonly SelectedLocation[] = [];
  let selected: SelectedLocation | null = null;
  let selectedKey = "";
  let candidate: CircleMarker | null = null;
  const draw = () => {
    pins.clearLayers();
    const groups = groupNearbyPins(places, (place) =>
      map.latLngToContainerPoint([place.latitudeWgs84, place.longitudeWgs84]),
    );
    for (const group of groups) {
      const first = group.members[0]!;
      const active = group.members.some(
        (p) => selected && locationKey(p) === locationKey(selected),
      );
      const center = map.containerPointToLatLng([group.x, group.y]);
      const names = group.members
        .map((p) =>
          p.originalSource === "amap"
            ? "所选机位"
            : labels.pin?.key === locationKey(p)
              ? labels.pin.title
              : p.name,
        )
        .join("、");
      const marker = L.marker(center, {
        title: names,
        alt: `选择${names}`,
        keyboard: true,
        zIndexOffset: active ? 1000 : 0,
        icon: L.divIcon({
          className: "pw-geo-marker",
          html: pinContent(
            group.members.length > 1
              ? `${group.members.length}处`
              : String(places.indexOf(first) + 1),
            active,
            names,
            labels.scores?.get(locationKey(first)),
          ),
          iconSize: [44, 44],
          iconAnchor: [22, 22],
        }),
      }).addTo(pins);
      marker.getElement()?.setAttribute("aria-label", `选择${names}`);
      marker.on("click", () =>
        group.members.length > 1 ? events.group(group.members) : events.select(first),
      );
    }
  };
  const center = () => {
    const { lat, lng } = map.getCenter();
    return locationFromMap({ latitude: lat, longitude: lng }, tdt ? "tianditu" : "osm");
  };
  map.on("moveend", () => {
    if (events.aiming()) events.move(center());
  });
  map.on("zoomend moveend", draw);
  map.on("click", (event: LeafletMouseEvent) => {
    if (events.aiming()) return;
    candidate?.remove();
    candidate = L.circleMarker(event.latlng, {
      radius: 9,
      color: "#b6532a",
      fillColor: "#fff4de",
      fillOpacity: 1,
      weight: 3,
    }).addTo(map);
    events.candidate(
      locationFromMap(
        { latitude: event.latlng.lat, longitude: event.latlng.lng },
        tdt ? "tianditu" : "osm",
      ),
    );
  });
  const focus = (zoom = 13) => {
    if (selected)
      map.setView([selected.latitudeWgs84, selected.longitudeWgs84], zoom, { animate: false });
  };
  let labels: MapLabels = {},
    overlay: ReturnType<typeof L.imageOverlay> | undefined;
  return {
    center,
    project(latitude, longitude) {
      return map.latLngToContainerPoint([latitude, longitude]);
    },
    watchViewport(repaint) {
      map.on("move zoom resize", repaint);
      return () => {
        map.off("move zoom resize", repaint);
      };
    },
    refine(point) {
      map.setView([point.latitudeWgs84, point.longitudeWgs84], 16, { animate: false });
    },
    decorate(next) {
      if (next.relief !== labels.relief) {
        overlay?.remove();
        overlay = undefined;
        if (next.relief) {
          const [s, w, n, e] = next.relief.bounds;
          overlay = L.imageOverlay(
            next.relief.url,
            [
              [s, w],
              [n, e],
            ],
            { interactive: false },
          ).addTo(map);
        }
      }
      labels = next;
      draw();
    },
    update(next, active) {
      places = next;
      selected = active;
      const key = active ? locationKey(active) : "";
      if (key !== selectedKey) {
        selectedKey = key;
        candidate?.remove();
        focus();
      }
      draw();
    },
    focus,
    fit() {
      if (places.length)
        map.fitBounds(
          places.map((p) => [p.latitudeWgs84, p.longitudeWgs84] as [number, number]),
          { padding: [45, 45], maxZoom: 12 },
        );
    },
    zoom(delta) {
      map.setZoom(map.getZoom() + delta);
    },
    interact(enabled) {
      for (const handler of [
        map.dragging,
        map.touchZoom,
        map.doubleClickZoom,
        map.boxZoom,
        map.keyboard,
      ])
        enabled ? handler.enable() : handler.disable();
    },
    resize() {
      map.invalidateSize();
    },
    clearCandidate() {
      candidate?.remove();
      candidate = null;
    },
    destroy() {
      map.remove();
    },
  };
}

type AmapSdk = {
  ImageLayer?: new (options: object) => unknown;
  Bounds?: new (sw: number[], ne: number[]) => unknown;
  Map: new (container: HTMLElement, options: object) => any;
  Marker: new (options: object) => any;
  Pixel: new (x: number, y: number) => any;
  LngLat: new (longitude: number, latitude: number) => any;
};
declare global {
  interface Window {
    AMap?: AmapSdk;
    _AMapSecurityConfig?: { serviceHost: string };
  }
}
let sdkPromise: Promise<AmapSdk> | null = null;
function loadAmap(config: PublicMapConfig) {
  if (window.AMap) return Promise.resolve(window.AMap);
  if (sdkPromise) return sdkPromise;
  window._AMapSecurityConfig = {
    serviceHost: `${window.location.origin}${config.amapServiceHost}`,
  };
  sdkPromise = new Promise<AmapSdk>((resolve, reject) => {
    const script = document.createElement("script");
    const timeout = window.setTimeout(() => fail(), 15000);
    const fail = () => {
      clearTimeout(timeout);
      script.remove();
      sdkPromise = null;
      reject(new Error("高德地图加载失败，请使用基础底图或重试。"));
    };
    script.async = true;
    script.src = `https://webapi.amap.com/maps?v=2.0&key=${encodeURIComponent(config.amapKey!)}`;
    script.onerror = fail;
    script.onload = () => {
      clearTimeout(timeout);
      if (window.AMap) resolve(window.AMap);
      else fail();
    };
    document.head.append(script);
  });
  return sdkPromise;
}

export async function createAmap(
  container: HTMLElement,
  config: PublicMapConfig,
  events: Events,
): Promise<MapEngine> {
  const AMap = await loadAmap(config);
  const map = new AMap.Map(container, {
    zoom: 7,
    center: [111.6, 33.8],
    viewMode: "2D",
    rotateEnable: false,
    resizeEnable: true,
    scrollWheel: false,
    showLabel: true,
  });
  await new Promise<void>((resolve, reject) => {
    const timeout = window.setTimeout(() => {
      map.destroy();
      reject(new Error("高德底图加载超时"));
    }, 20000);
    map.on("complete", () => {
      clearTimeout(timeout);
      resolve();
    });
  });
  let places: readonly SelectedLocation[] = [];
  let selected: SelectedLocation | null = null;
  let key = "";
  let markers: any[] = [];
  let candidate: any = null;
  const position = (place: SelectedLocation) => {
    const p = mapPoint(place, "amap");
    return [p.longitude, p.latitude];
  };
  const draw = () => {
    map.remove(markers);
    markers = [];
    for (const group of groupNearbyPins(places, (place) => {
      const p = position(place);
      const px = map.lngLatToContainer(new AMap.LngLat(p[0]!, p[1]!));
      return { x: px.x, y: px.y };
    })) {
      const first = group.members[0]!;
      const names = group.members
        .map((p) =>
          p.originalSource === "tianditu"
            ? "所选机位"
            : labels.pin?.key === locationKey(p)
              ? labels.pin.title
              : p.name,
        )
        .join("、");
      const active = group.members.some(
        (p) => selected && locationKey(p) === locationKey(selected),
      );
      const content = pinContent(
        group.members.length > 1 ? `${group.members.length}处` : String(places.indexOf(first) + 1),
        active,
        names,
        labels.scores?.get(locationKey(first)),
      );
      content.setAttribute("role", "button");
      content.setAttribute("aria-label", `选择${names}`);
      content.tabIndex = 0;
      const choose = () =>
        group.members.length > 1 ? events.group(group.members) : events.select(first);
      content.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          choose();
        }
      });
      const marker = new AMap.Marker({
        position: position(first),
        content,
        offset: new AMap.Pixel(-22, -22),
        bubble: false,
        zIndex: active ? 200 : 100,
      });
      marker.on("click", choose);
      markers.push(marker);
    }
    map.add(markers);
  };
  map.on("zoomend", draw);
  const center = () => {
    const point = map.getCenter();
    return locationFromMap({ latitude: point.getLat(), longitude: point.getLng() }, "amap");
  };
  map.on("moveend", () => {
    if (events.aiming()) events.move(center());
  });
  map.on("moveend", draw);
  map.on("complete", () => events.status(""));
  map.on("click", (e: { lnglat: { getLat(): number; getLng(): number } }) => {
    if (events.aiming()) return;
    if (candidate) map.remove(candidate);
    candidate = new AMap.Marker({
      position: [e.lnglat.getLng(), e.lnglat.getLat()],
      content: pinContent("＋", true, "待选位置"),
      offset: new AMap.Pixel(-22, -22),
    });
    map.add(candidate);
    events.candidate(
      locationFromMap({ latitude: e.lnglat.getLat(), longitude: e.lnglat.getLng() }, "amap"),
    );
  });
  const focus = (zoom = 13) => {
    if (selected) map.setZoomAndCenter(zoom, position(selected), true);
  };
  let labels: MapLabels = {},
    overlay: unknown;
  return {
    center,
    project(latitude, longitude) {
      const p = wgs84ToGcj02({ latitude, longitude, system: "wgs84" });
      const pixel = map.lngLatToContainer(new AMap.LngLat(p.longitude, p.latitude));
      return { x: pixel.getX(), y: pixel.getY() };
    },
    watchViewport(repaint) {
      const events = ["mapmove", "zoomchange", "resize", "moveend"];
      for (const event of events) map.on(event, repaint);
      return () => {
        for (const event of events) map.off(event, repaint);
      };
    },
    refine(point) {
      map.setZoomAndCenter(16, position(point), true);
    },
    decorate(next) {
      if (next.relief !== labels.relief) {
        if (overlay) map.remove(overlay);
        overlay = undefined;
        if (next.relief && AMap.ImageLayer && AMap.Bounds) {
          const pair = (latitude: number, longitude: number) => {
            const p = wgs84ToGcj02({ latitude, longitude, system: "wgs84" });
            return [p.longitude, p.latitude];
          };
          const [s, w, n, e] = next.relief.bounds;
          overlay = new AMap.ImageLayer({
            url: next.relief.url,
            bounds: new AMap.Bounds(pair(s, w), pair(n, e)),
            zooms: [3, 20],
            zIndex: 12,
          });
          map.add(overlay);
        }
      }
      labels = next;
      draw();
    },
    update(next, active) {
      places = next;
      selected = active;
      const nextKey = active ? locationKey(active) : "";
      if (key !== nextKey) {
        key = nextKey;
        if (candidate) map.remove(candidate);
        focus();
      }
      draw();
    },
    focus,
    fit() {
      if (markers.length) map.setFitView(markers, false, [45, 45, 45, 45], 12);
    },
    zoom(delta) {
      map.setZoom(map.getZoom() + delta);
    },
    interact(enabled) {
      map.setStatus({
        dragEnable: enabled,
        zoomEnable: enabled,
        doubleClickZoom: enabled,
        keyboardEnable: enabled,
      });
    },
    resize() {
      map.resize?.();
    },
    clearCandidate() {
      if (candidate) map.remove(candidate);
      candidate = null;
    },
    destroy() {
      map.destroy();
    },
  };
}
