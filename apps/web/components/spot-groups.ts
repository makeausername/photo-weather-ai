import { distanceMeters } from "./position-tools";
import { fold, type findSpots } from "./spot-library";

type Result = ReturnType<typeof findSpots>[number];
type Group = { primary: Result; nearby: Result[] };
// Bucket by label and coarse latitude. Compare geodesic distances before folding any rows.
export function groupSpots(items: Result[]) {
  const groups: Group[] = [];
  const buckets = new Map<string, Group[]>();
  for (const item of items) {
    const name = fold(item.point.name);
    const band = Math.floor(item.point.latitudeWgs84 * 500);
    const key = (n: number) => item.region + ":" + name + ":" + n;
    let match: Group | undefined;
    if (name !== "未命名观景点") {
      for (let n = band - 1; n <= band + 1 && !match; n++) {
        match = buckets
          .get(key(n))
          ?.find((g) => distanceMeters(g.primary.point, item.point) <= 120);
      }
    }
    if (match) {
      match.nearby.push(item);
      continue;
    }
    const next: Group = { primary: item, nearby: [] };
    groups.push(next);
    if (!buckets.has(key(band))) buckets.set(key(band), []);
    buckets.get(key(band))!.push(next);
  }
  return groups;
}
