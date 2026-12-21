"""Build the API's WGS84 OSM lookup. See docs/weather-verification.md."""
import argparse
from collections import Counter
import gzip
import json
import pathlib
import tempfile

import opencc
import osmium
import shapely

PROVINCES = set(("北京市 天津市 上海市 重庆市 内蒙古自治区 新疆维吾尔自治区 宁夏回族自治区 "
                 "广西壮族自治区 西藏自治区 河北省 山西省 辽宁省 吉林省 黑龙江省 江苏省 "
                 "浙江省 安徽省 福建省 江西省 山东省 河南省 湖北省 湖南省 广东省 海南省 "
                 "四川省 贵州省 云南省 陕西省 甘肃省 青海省").split())

convert = opencc.OpenCC("t2s").convert


def extract(source, temporary):
    if temporary.exists():
        return
    # Retain only ways/nodes referenced by administrative relations.
    with osmium.BackReferenceWriter(temporary, source) as writer:
        for r in osmium.FileProcessor(source, osmium.osm.RELATION).with_filter(
            osmium.filter.TagFilter(("boundary", "administrative"))
        ):
            if r.tags.get("admin_level") in {"3", "4", "5", "6", "7", "8"}:
                writer.add(r)


def areas(temporary, labels):
    factory = osmium.geom.WKBFactory()
    for area in osmium.FileProcessor(temporary).with_areas().with_filter(
        osmium.filter.EntityFilter(osmium.osm.AREA)
    ):
        t = area.tags
        name = convert(t.get("name:zh-Hans") or t.get("name:zh") or t.get("name") or "")
        if not name or not t.get("admin_level") or area.from_way():
            continue
        if area.orig_id() not in labels:
            continue
        try:
            geom = shapely.from_wkb(factory.create_multipolygon(area))
        except RuntimeError:
            print("Cannot assemble", area.orig_id(), name, flush=True)
            continue
        if geom.is_empty:
            continue
        if not geom.is_valid:
            geom = shapely.make_valid(geom, method="structure", keep_collapsed=False)
        yield area.orig_id(), int(t["admin_level"]), name, geom


def ring(points):
    coords = [round(v * 100000) for p in points.coords for v in p[:2]]
    return coords[:2] + [v - prev for v, prev in zip(coords[2:], coords)]


def hierarchy(temporary):
    # Use explicit OSM subarea links to recover the parent of a polygon when a
    # cross-extract parent ring is incomplete. Never attach the nearest place.
    ancestry = {}
    names = {}
    taiwan = "taiwan" in temporary.name
    for r in osmium.FileProcessor(temporary, osmium.osm.RELATION):
        name = convert(r.tags.get("name:zh-Hans") or r.tags.get("name:zh") or r.tags.get("name") or "")
        level = r.tags.get("admin_level")
        if not name or not level:
            continue
        if level == "3" and name in {"香港", "澳门"} or level == "4" and name in PROVINCES:
            rank = 0
        elif taiwan:
            if level not in {"4", "7", "8"}:
                continue
            rank = 1 if level == "4" else 2
        elif level in {"5", "6"}:
            rank = int(level) - 4
        else:
            continue
        names[r.id] = (rank, name)
        for m in r.members:
            if m.role == "subarea" and m.type == "r":
                ancestry.setdefault(m.ref, set()).add(r.id)

    def chain(rid):
        rank, name = names[rid]
        labels = ["", "", ""]
        labels[rank] = name
        if taiwan and rank:
            labels[0] = "台湾"
        options = [p for p in ancestry.get(rid, ()) if p in names and names[p][0] < rank]
        if options:
            parents = [chain(p) for p in options]
            for i in range(rank):
                values = {p[i] for p in parents if p[i]}
                if len(values) == 1:
                    labels[i] = values.pop()
        return labels
    return {rid: chain(rid) for rid in names}


def build(sources, output, version, folder):
    data = {}
    labels = {}
    reader = osmium.MergeInputReader()
    for source in sources:
        temporary = pathlib.Path(source + ".admin.osm.pbf")
        extract(source, temporary)
        labels.update(hierarchy(temporary))
        reader.add_file(str(temporary))
    # Coastal ways split between the extracts must be joined before ring assembly.
    merged = pathlib.Path(folder) / "national.osm.pbf"
    with osmium.SimpleWriter(merged) as writer:
        reader.apply(writer)
    for rid, level, name, geom in areas(merged, labels):
        if rid not in labels or rid in data:
            continue
        path = labels[rid]
        if not path[0] and not geom.intersects(shapely.box(73, 3, 136, 54)):
            continue
        if not path[0] and not name.endswith(("市", "州", "地区", "盟", "区", "旗", "县")):
            continue
        simplified = geom.simplify(0.00018, preserve_topology=True)
        polygons = [[ring(p.exterior), *map(ring, p.interiors)]
                    for p in shapely.get_parts(simplified) if p.geom_type == "Polygon" and not p.is_empty]
        if polygons:
            data[rid] = [path, polygons]
    print('OSM', Counter(bool(row[0][0]) for row in data.values()), flush=True)
    if len(data) < 3000:
        raise ValueError("Incomplete inputs")
    raw = json.dumps({"version": version, "regions": list(data.values())},
                     separators=(",", ":"), ensure_ascii=False).encode()
    output.write_bytes(gzip.compress(raw, compresslevel=6, mtime=0))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("sources", nargs="+")
    parser.add_argument("--output", required=True, type=pathlib.Path)
    parser.add_argument("--version", required=True)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as folder:
        build(args.sources, args.output, args.version, folder)
