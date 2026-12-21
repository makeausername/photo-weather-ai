// Run after the API build. This small companion file keeps the full polygons off phones.
import { readFileSync, writeFileSync } from "node:fs";
import { resolveRegion } from "../apps/api/dist/point-region.js";
import { regionLabel, viewpointRegions } from "../packages/shared/dist/index.js";

const dir = new URL("../apps/web/public/", import.meta.url);
const { rows } = JSON.parse(readFileSync(new URL("photo-spots-20261220.json", dir), "utf8"));
const areas = {};
const counts = {};
for (const [id, , , latitude, longitude] of rows) {
  const region = resolveRegion({ latitude, longitude });
  counts[region.status] = (counts[region.status] ?? 0) + 1;
  const province = viewpointRegions.find((p) => region.province?.startsWith(p.name))?.name;
  areas[id] = [
    latitude,
    longitude,
    province ?? "",
    regionLabel(region),
    [region.city, region.district].filter(Boolean).join(" "),
  ];
}
if (!counts.district || counts.district < rows.length * 0.85)
  throw Error("Check boundary coverage");
console.log(counts);
writeFileSync(
  new URL("photo-regions-20261220.json", dir),
  JSON.stringify({
    source: "© OpenStreetMap contributors",
    license: "ODbL-1.0",
    areas,
  }) + "\n",
);
