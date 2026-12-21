import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import type { PointRegion } from "@photo-weather/shared";

type Polygon = {
  path: string[];
  west: number;
  east: number;
  south: number;
  north: number;
  rings: Int32Array[];
};
type Index = { version: string; boxes: Map<number, Polygon[]> };
let cache: Index | undefined;

// WGS84 in 1e-5 degrees. Use full-resolution input, independent of the weather grid.
function load(): Index {
  const file = new URL("../admin-areas.json.gz", import.meta.url);
  const { version, regions } = JSON.parse(gunzipSync(readFileSync(file)).toString()) as {
    version: string;
    regions: [string[], number[][][]][];
  };
  const boxes = new Map<number, Polygon[]>();
  for (const [path, parts] of regions)
    for (const part of parts) {
      for (const ring of part) for (let i = 2; i < ring.length; i++) ring[i]! += ring[i - 2]!;
      const outer = part[0]!;
      let west = Infinity,
        east = -Infinity,
        south = Infinity,
        north = -Infinity;
      for (let i = 0; i < outer.length; i += 2) {
        west = Math.min(west, outer[i]!);
        east = Math.max(east, outer[i]!);
        south = Math.min(south, outer[i + 1]!);
        north = Math.max(north, outer[i + 1]!);
      }
      const polygon = {
        path,
        west,
        east,
        south,
        north,
        rings: part.map((r) => Int32Array.from(r)),
      };
      for (let x = Math.floor((west - 100) / 1e5); x <= Math.floor((east + 100) / 1e5); x++)
        for (let y = Math.floor((south - 100) / 1e5); y <= Math.floor((north + 100) / 1e5); y++) {
          const key = x * 360 + y;
          const cell = boxes.get(key) ?? [];
          cell.push(polygon);
          boxes.set(key, cell);
        }
    }
  return { version, boxes };
}

// Even-odd rule handles holes. Treat the simplification band as uncertain.
export function classifyPolygon(rings: Int32Array[], x: number, y: number, cos: number) {
  let inside = false;
  for (const ring of rings) {
    for (let i = 2; i < ring.length; i += 2) {
      const ax = ring[i - 2]!,
        ay = ring[i - 1]!,
        bx = ring[i]!,
        by = ring[i + 1]!;
      if (ay > y !== by > y && x < ax + ((bx - ax) * (y - ay)) / (by - ay)) inside = !inside;
      if (
        x < Math.min(ax, bx) - 100 ||
        x > Math.max(ax, bx) + 100 ||
        y < Math.min(ay, by) - 50 ||
        y > Math.max(ay, by) + 50
      )
        continue;
      const dx = (bx - ax) * cos,
        dy = by - ay,
        px = (x - ax) * cos,
        py = y - ay;
      const t = Math.max(0, Math.min(1, (dx * px + dy * py) / (dx * dx + dy * dy || 1)));
      if ((px - t * dx) ** 2 + (py - t * dy) ** 2 <= 30 ** 2) return "near";
    }
  }
  return inside ? "inside" : "outside";
}

export function resolveRegion({
  latitude,
  longitude,
}: {
  latitude: number;
  longitude: number;
}): PointRegion {
  const { boxes, version } = (cache ??= load());
  const x = longitude * 1e5,
    y = latitude * 1e5,
    cos = Math.cos((latitude * Math.PI) / 180);
  const matches = [new Set<string>(), new Set<string>(), new Set<string>()];
  let uncertain = 3;
  const neighbors = new Set<string>();
  for (const p of boxes.get(Math.floor(longitude) * 360 + Math.floor(latitude)) ?? []) {
    if (x < p.west - 100 || x > p.east + 100 || y < p.south - 100 || y > p.north + 100) continue;
    const match = classifyPolygon(p.rings, x, y, cos);
    if (match === "outside") continue;
    const level = p.path[2] ? 2 : p.path[1] ? 1 : 0;
    if (match === "near") {
      uncertain = Math.min(uncertain, level);
      neighbors.add(p.path[level]!);
    }
    for (const [rank, label] of p.path.entries()) {
      if (label && (match === "inside" || rank < level)) matches[rank]!.add(label);
    }
  }
  for (const [i, set] of matches.entries()) if (set.size > 1) uncertain = Math.min(uncertain, i);
  const get = (level: number) => (level < uncertain ? [...matches[level]!][0] : undefined);
  const province = get(0),
    city = get(1),
    district = get(2);
  if (uncertain < 3) {
    for (const name of matches[uncertain]!) neighbors.add(name);
    return {
      version,
      province,
      city,
      district,
      status: "boundary",
      candidates: [...neighbors].slice(0, 4),
    };
  }
  if (!province && !city && !district) return { version, status: "unknown" };
  return { version, province, city, district, status: district ? "district" : "partial" };
}
