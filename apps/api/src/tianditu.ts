import {
  MockGeoProvider,
  normalizePlaceResult,
  type PlaceSearchOptions,
  type GeoPlaceResult,
} from "@photo-weather/geo";
import type { Coordinates } from "@photo-weather/shared";
import { z } from "zod";

const coordinate = z
  .string()
  .trim()
  .regex(/^-?\d+(?:\.\d+)?$/)
  .transform(Number);
const pair = z.tuple([coordinate, coordinate]);
const text = (value: unknown) =>
  typeof value === "string" ? value.trim().slice(0, 200) || undefined : undefined;
const row = z.record(z.string(), z.unknown());
function parsePOI(input: unknown): GeoPlaceResult | null {
  const parsed = row.safeParse(input);
  if (!parsed.success) return null;
  const poi = parsed.data;
  const name = text(poi.name);
  const coords = pair.safeParse(text(poi.lonlat)?.split(","));
  if (!name || !coords.success) return null;
  const [longitude, latitude] = coords.data;
  if (Math.abs(longitude) > 180 || Math.abs(latitude) > 90 || (longitude === 0 && latitude === 0))
    return null;
  const id = text(poi.hotPointID) ?? text(poi.poiID) ?? [longitude, latitude, name].join("/");
  // CGCS2000 geographic coordinates approximate WGS84 at our DEM resolution.
  return normalizePlaceResult({
    name,
    id,
    providerPlaceId: id,
    source: "tianditu",
    countryCode: "CN",
    address: text(poi.address),
    province: text(poi.province),
    city: text(poi.city),
    district: text(poi.county),
    coordinatesWgs84: { longitude, latitude, system: "wgs84" },
    isVerified: false,
    locationType: "poi",
  });
}

// Reuse only coordinate helpers. All network operations have an explicit implementation.
export class TiandituProvider extends MockGeoProvider {
  constructor(
    private readonly token: string,
    private readonly fetcher: typeof fetch = fetch,
  ) {
    super();
  }
  private async request(search: boolean, params: Record<string, unknown>) {
    const url = new URL(
      search ? "https://api.tianditu.gov.cn/v2/search" : "https://api.tianditu.gov.cn/geocoder",
    );
    url.searchParams.set("postStr", JSON.stringify(params));
    url.searchParams.set("type", search ? "query" : "geocode");
    url.searchParams.set("tk", this.token);
    const response = await this.fetcher(url, {
      signal: AbortSignal.timeout(8000),
      cache: "no-store",
      redirect: "error",
    });
    if (!response.ok) throw Error("Tianditu unavailable");
    const data = row.parse(await response.json());
    const status = row.safeParse(data.status);
    const code = String(status.success ? status.data.infocode : data.status ?? "");
    if (data.error || (code && !["1000", "0"].includes(code)))
      throw Error("Tianditu rejected request");
    return data;
  }
  override async searchPlace(query: string, options: PlaceSearchOptions = {}) {
    const count = Math.min(20, Math.max(1, options.limit ?? 8));
    const data = await this.request(true, {
      keyWord: query.trim(),
      level: 5,
      mapBound: "-180,-90,180,90",
      queryType: 1,
      start: 0,
      count,
      show: "2",
    });
    if (
      !Array.isArray(data.pois) &&
      data.count == null &&
      !data.area &&
      !data.statistics &&
      !data.prompt
    )
      throw Error("Invalid search response");
    const list = Array.isArray(data.pois) ? data.pois : [];
    const area = row.safeParse(data.area);
    if (!list.length && area.success)
      list.push({ ...area.data, lonlat: area.data.lonlat ?? area.data.center });
    return list
      .slice(0, count)
      .map(parsePOI)
      .filter((p): p is GeoPlaceResult => !!p);
  }
  override async geocode(address: string) {
    const first = (await this.searchPlace(address, { limit: 1 }))[0];
    if (!first) throw Error("No geocoding result");
    return first;
  }
  override async reverseGeocode(point: Coordinates) {
    if (point.system !== "wgs84" || !this.validateCoordinates(point).ok)
      throw Error("Expected WGS84");
    const data = await this.request(false, { lon: point.longitude, lat: point.latitude, ver: 1 });
    const result = row.parse(data.result);
    const formattedAddress = text(result.formatted_address) ?? text(result.formattedAddress);
    if (!formattedAddress) throw Error("Unknown address");
    const info = row.parse(result.addressComponent ?? {});
    return {
      formattedAddress,
      place: normalizePlaceResult({
        name: text(info.poi) ?? formattedAddress,
        address: formattedAddress,
        province: text(info.province),
        city: text(info.city),
        district: text(info.county),
        source: "tianditu",
        coordinatesWgs84: { ...point, system: "wgs84" },
      }),
    };
  }
}
