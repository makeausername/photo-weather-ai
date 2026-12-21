import { parsePoint, type System } from "./position-tools";
import type { SelectedLocation } from "./selected-location";

export type ImportKind = "photo" | "gpx" | "coords";
export type PointSample = {
  lat: number;
  lng: number;
  title: string;
  segment: number;
  alt?: number;
};
export const fileLimits = { photo: 64, gpx: 6, coords: 1 };
const maxPoints = 30000;
function valid(lat: number, lng: number) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180)
    throw Error("坐标无效，请核对经纬度。");
}
export function importSelection(
  p: PointSample,
  kind: ImportKind,
  system: System,
): SelectedLocation {
  valid(p.lat, p.lng);
  const selected = parsePoint(p.lat.toFixed(8) + "," + p.lng.toFixed(8), "lat", "WGS84", p.title);
  const source = kind === "photo" ? "照片 GPS" : kind === "gpx" ? "GPX 选点" : "坐标导入";
  return {
    ...selected,
    coordinateSource:
      source +
      " · " +
      (kind === "coords" && system !== "WGS84" ? system + " 转换，近似 WGS84" : "WGS84"),
  };
}

export function parseRows(raw: string, order: "lat" | "lng", system: System): PointSample[] {
  const text = raw.trim().replace(/^\uFEFF/, "");
  if (text.length > 1048576) throw Error("坐标文本过大，请分批导入。");
  const lines = text
    .split(/\r\n?|\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (lines.length > 5001) throw Error("一次最多 5000 个坐标。");
  const cells = (line: string) =>
    line
      .split(/[,，;；\t]/.test(line) ? /[,，;；\t]/ : /\s+/)
      .map((s) => s.trim().replace(/^"([^"]*)"$/, "$1"));
  const first = cells(lines[0] ?? "").map((c) => c.toLowerCase());
  let lat = first.findIndex((c) => /^(纬度|lat|latitude)$/.test(c)),
    lng = first.findIndex((c) => /^(经度|lng|lon|longitude)$/.test(c));
  const header = lat >= 0 && lng >= 0;
  let title = first.findIndex((c) => /^(地名|名称|机位|name|title)$/.test(c));
  if (header) lines.shift();
  else {
    lat = order === "lat" ? 0 : 1;
    lng = 1 - lat;
    title = 2;
  }
  if (!lines.length || lines.length > 5000) throw Error("请提供 1 至 5000 行坐标。");
  return lines.map((line, i) => {
    const row = cells(line);
    try {
      if (row.length < 2 || row.length > (header ? first.length : 3)) throw Error();
      const point = parsePoint(row[lat] + "," + row[lng], "lat", system, "");
      return {
        lat: point.latitudeWgs84,
        lng: point.longitudeWgs84,
        title: row[title]?.slice(0, 48) || "坐标 " + (i + 1),
        segment: i,
      };
    } catch {
      throw Error("第 " + (i + (header ? 2 : 1)) + " 行无效，请核对列顺序、分隔符和坐标范围。");
    }
  });
}

export function parseTrack(text: string): PointSample[] {
  if (text.length > 6291456 || /<!DOCTYPE|<!ENTITY/i.test(text))
    throw Error("请使用不含外部声明、大小不超过 6 MB 的 GPX。");
  const doc = new DOMParser().parseFromString(text, "application/xml");
  const root = doc.documentElement;
  if (root.localName !== "gpx" || doc.getElementsByTagNameNS("*", "parsererror").length)
    throw Error("GPX 格式错误，请重新导出。");
  const points: PointSample[] = [];
  const allowed: Record<string, string> = { wpt: "gpx", trkpt: "trkseg", rtept: "rte" };
  let section: Element | null = null,
    segment = 0;
  const decimal = (s: string | null | undefined) =>
    s && /^[+-]?\d+(?:\.\d+)?$/.test(s.trim()) ? Number(s) : NaN;
  for (const el of Array.from(root.getElementsByTagName("*"))) {
    const kind = el.localName;
    if (
      !Object.hasOwn(allowed, kind) ||
      el.namespaceURI !== root.namespaceURI ||
      el.parentElement?.localName !== allowed[kind]
    )
      continue;
    if (points.length >= maxPoints) throw Error("轨迹超过 3 万个点，请分段导出。");
    if (section !== el.parentElement || kind === "wpt") {
      section = el.parentElement;
      segment++;
    }
    const lat = decimal(el.getAttribute("lat")),
      lng = decimal(el.getAttribute("lon"));
    valid(lat, lng);
    const children = Array.from(el.children);
    const field = (key: string) => children.find((e) => e.localName === key)?.textContent?.trim();
    const ele = decimal(field("ele"));
    const title =
      field("name")?.slice(0, 48) ||
      { wpt: "航点", trkpt: "轨迹点", rtept: "路线点" }[kind] + " " + (points.length + 1);
    points.push({ lat, lng, segment, title, alt: Number.isFinite(ele) ? ele : undefined });
  }
  if (!points.length) throw Error("GPX 内未找到航点、路线点或轨迹点。");
  return points;
}

export async function readPoints(
  file: File,
  kind: ImportKind,
  order: "lat" | "lng",
  system: System,
): Promise<PointSample[]> {
  if (!file.size || file.size > fileLimits[kind] * 1024 * 1024)
    throw Error("文件为空或超过 " + fileLimits[kind] + " MB。");
  if (kind === "gpx") return parseTrack(await file.text());
  if (kind === "coords") return parseRows(await file.text(), order, system);
  try {
    const exifr = await import("exifr");
    const gps = await exifr.gps(file);
    const { latitude: lat, longitude: lng } = gps;
    valid(lat, lng);
    if (lat === 0 && lng === 0) throw Error();
    return [{ lat, lng, segment: 0, title: "照片拍摄位置" }];
  } catch {
    throw Error("没有读到有效 GPS，请选择含定位信息的原图。聊天软件可能已移除定位。");
  }
}

// Project only the local preview. Never simplify the coordinates used for selection.
export function trackPreview(points: PointSample[]) {
  let minX = 180,
    maxX = -180,
    minY = 90,
    maxY = -90;
  for (const p of points) {
    minX = Math.min(minX, p.lng);
    maxX = Math.max(maxX, p.lng);
    minY = Math.min(minY, p.lat);
    maxY = Math.max(maxY, p.lat);
  }
  const k = Math.cos(((minY + maxY) * Math.PI) / 360);
  const scale = Math.min(
    284 / Math.max((maxX - minX) * k, 1e-9),
    100 / Math.max(maxY - minY, 1e-9),
  );
  const project = (p: PointSample) =>
    [
      150 + (p.lng - (minX + maxX) / 2) * scale * k,
      58 - (p.lat - (minY + maxY) / 2) * scale,
    ] as const;
  let path = "";
  const step = Math.max(1, Math.ceil(points.length / 900));
  points.forEach((p, i) => {
    const start = p.segment !== points[i - 1]?.segment,
      end = p.segment !== points[i + 1]?.segment;
    if (!start && !end && i % step !== 0) return;
    const [x, y] = project(p);
    path += (start ? "M" : "L") + x.toFixed(1) + " " + y.toFixed(1) + (start && end ? "h0.2" : "");
  });
  return { path, project };
}
