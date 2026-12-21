import { wgs84ToGcj02 } from "@photo-weather/geo";
import type { MapSettings } from "@photo-weather/shared";
import type { PlaceSearchResult } from "./place-search-card";
import { apiBaseUrl, publicApiFetch } from "./api-client";

type Plan = {
  provider: MapSettings["search"];
  fallback: MapSettings["fallback"];
  browserKey?: string;
  ticket?: string;
};
export type Region = { name: string; code: string };
type Point = { latitude: number; longitude: number };
type Payload = { keyword: string; area?: string; near?: Point } | { point: Point };
type ResponseData = {
  places?: Record<string, unknown>[];
  cities?: Region[];
  address?: string;
  failure?: boolean;
};
export type LookupResult = {
  results: PlaceSearchResult[];
  cities: Region[];
  fallback: Plan["fallback"];
  problem?: string;
};
function label(value: unknown) {
  return typeof value === "string" ? value.trim().slice(0, 150) : "";
}
export function browserPlaces(data: ResponseData): PlaceSearchResult[] {
  const list: PlaceSearchResult[] = [];
  if (!Array.isArray(data.places)) throw Error("地点响应不完整");
  for (const entry of data.places.slice(0, 12)) {
    const name = label(entry?.name),
      pair = label(entry?.lonlat).split(/\s*[,，]\s*|\s+/);
    if (!name || pair.length !== 2 || !pair.every((v) => /^-?\d+(?:\.\d+)?$/.test(v))) continue;
    const longitude = Number(pair[0]),
      latitude = Number(pair[1]);
    if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180 || (!longitude && !latitude)) continue;
    const gcj = wgs84ToGcj02({ latitude, longitude, system: "wgs84" });
    const id = "tdt:" + longitude + "," + latitude + ":" + name;
    if (list.some((p) => p.id === id)) continue;
    list.push({
      id,
      name,
      address: label(entry.address) || null,
      province: label(entry.province) || null,
      city: label(entry.city) || null,
      district: label(entry.county) || null,
      source: "tianditu",
      locationType: entry.region ? "area" : "poi",
      latitudeWgs84: latitude,
      longitudeWgs84: longitude,
      latitudeGcj02: gcj.latitude,
      longitudeGcj02: gcj.longitude,
      elevation: null,
      isVerified: false,
    });
  }
  if (data.places.length && !list.length) throw Error("地点坐标无效");
  return list;
}
export function ranking(keyword: string, p: Pick<PlaceSearchResult, "name" | "locationType">) {
  let score = p.name === keyword ? 60 : p.name.includes(keyword) ? 25 : 0;
  if (/山顶|山峰|垭口|观景|平台|摄影|日出|山脊|峰$|岭$/.test(p.name)) score += 10;
  if (
    /宾馆|农庄|酒店|客栈|旅馆|餐厅|餐馆|商店|售票|停车|入口|山门|民宿|超市/.test(p.name) &&
    p.name !== keyword
  )
    score -= 40;
  if (p.locationType === "area") score -= 5;
  return score;
}
function sdk(key: string, payload: Payload, signal?: AbortSignal) {
  return new Promise<ResponseData>((resolve, reject) => {
    if (!/^[a-zA-Z0-9_-]{16,128}$/.test(key) || signal?.aborted)
      return reject(Error("无法启动查询"));
    const frame = document.createElement("iframe"),
      channel = new MessageChannel();
    frame.title = "天地图地名服务";
    // LocalSearch needs a laid-out map and a non-opaque origin for the domain allowlist.
    // Load the trusted official SDK in its own document to contain its parser writes.
    frame.tabIndex = -1;
    frame.setAttribute("aria-hidden", "true");
    frame.style.cssText =
      "position:fixed;width:320px;height:220px;left:-9999px;top:0;visibility:hidden;pointer-events:none";
    frame.referrerPolicy = "origin";
    frame.src = "/tdt-lookup.html#" + key;
    let finished = false;
    const stop = (value?: ResponseData) => {
      if (finished) return;
      finished = true;
      window.clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      channel.port1.close();
      frame.remove();
      if (!value || value.failure) reject(Error("天地图浏览器端查询不可用"));
      else resolve(value);
    };
    const abort = () => stop();
    const timer = window.setTimeout(abort, 11000);
    signal?.addEventListener("abort", abort, { once: true });
    channel.port1.onmessage = (e) => stop(e.data);
    frame.onerror = abort;
    frame.onload = () => {
      if (finished) return;
      try {
        frame.contentWindow?.postMessage(
          { type: "photo-weather-lookup", ...payload },
          location.origin,
          [channel.port2],
        );
      } catch {
        stop();
      }
    };
    document.body.appendChild(frame);
  });
}
async function browserLookup<T>(
  plan: Plan,
  input: Payload,
  parse: (data: ResponseData) => T,
  signal?: AbortSignal,
) {
  if (!plan.browserKey) throw Error("浏览器密钥不可用");
  let failures = 1;
  try {
    const out = parse(await sdk(plan.browserKey, input, signal));
    failures = 0;
    return out;
  } finally {
    if (plan.ticket && !signal?.aborted)
      void fetch(apiBaseUrl + "/maps/usage", {
        method: "POST",
        keepalive: true,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ticket: plan.ticket, calls: 1, failures }),
      }).catch(() => {});
  }
}
async function resolvePlan(kind: "search" | "fallback" | "reverse", signal?: AbortSignal) {
  return publicApiFetch<Plan>("/maps/lookup?kind=" + kind, { cache: "no-store", signal });
}
export async function searchLocations(
  keyword: string,
  opts: { signal?: AbortSignal; area?: string; near?: Point; fallback?: boolean } = {},
): Promise<LookupResult> {
  const { signal, area } = opts;
  const plan = await resolvePlan(opts.fallback ? "fallback" : "search", signal);
  const fallback = opts.fallback ? "off" : plan.fallback;
  const empty = { results: [], cities: [], fallback };
  if (plan.provider === "off")
    return { ...empty, problem: "地点搜索未开启，请使用地图或坐标选点。" };
  try {
    let results: PlaceSearchResult[],
      cities: Region[] = [];
    if (plan.provider === "tdt_browser") {
      const data = await browserLookup(
        plan,
        { keyword, area, near: opts.near },
        (response) => ({
          results: browserPlaces(response),
          cities: Array.isArray(response.cities)
            ? response.cities
                .filter((r) => /^156\d{6}$/.test(r?.code) && label(r?.name))
                .slice(0, 8)
                .map((r) => ({ code: r.code, name: label(r.name) }))
            : [],
        }),
        signal,
      );
      results = data.results;
      cities = data.cities;
    } else {
      const response = await publicApiFetch<{ results: PlaceSearchResult[] }>(
        "/search/places?q=" + encodeURIComponent(keyword) + (opts.fallback ? "&fallback=1" : ""),
        { signal, cache: "no-store" },
      );
      results = response.results;
    }
    const valid = results.filter(
      (p) =>
        p.source !== "mock" &&
        Number.isFinite(p.latitudeWgs84) &&
        Math.abs(p.latitudeWgs84) <= 90 &&
        Number.isFinite(p.longitudeWgs84) &&
        Math.abs(p.longitudeWgs84) <= 180,
    );
    return {
      results: valid.sort((a, b) => ranking(keyword, b) - ranking(keyword, a)),
      cities,
      fallback,
    };
  } catch (error) {
    if (signal?.aborted) throw error;
    return {
      ...empty,
      problem:
        plan.provider === "tdt_browser"
          ? "天地图暂时没有响应，请重试或按坐标定位。"
          : "地点搜索暂不可用，请重试或按坐标定位。",
    };
  }
}
export async function nearbyAddress(point: Point, signal?: AbortSignal) {
  const plan = await resolvePlan("reverse", signal);
  if (plan.provider === "off") return { available: false };
  if (plan.provider === "tdt_browser")
    return browserLookup(
      plan,
      { point },
      (data) => {
        if (typeof data.address !== "string") throw Error("地址格式错误");
        const address = label(data.address);
        return { available: !!address, address, name: address };
      },
      signal,
    );
  return publicApiFetch<{ available: boolean; address?: string; name?: string }>(
    "/search/reverse-geocode?lat=" + point.latitude + "&lng=" + point.longitude,
    { signal, cache: "no-store" },
  );
}
