export type PublicMapConfig = {
  provider: "osm" | "amap" | "tianditu" | "off";
  tdtKey?: string;
  ticket?: string;
  search?: "amap" | "tianditu" | "tdt_browser" | "open_meteo" | "off";
  reverse?: "amap" | "tianditu" | "tdt_browser" | "off";
  amapKey: string | null;
  amapServiceHost: string;
  tileUrl: string;
  tileAttribution: string;
  tileAttributionUrl: string;
};

export function tiandituTiles(layer: "vec" | "cva", key: string) {
  return `https://t{s}.tianditu.gov.cn/${layer}_w/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=${layer}&STYLE=default&TILEMATRIXSET=w&FORMAT=tiles&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}&tk=${encodeURIComponent(key)}`;
}
