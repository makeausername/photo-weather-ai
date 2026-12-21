"""Regenerate the read-only ODbL catalogue from local Geofabrik PBFs. See docs/photography-spots.md."""
import argparse
import collections
import json
import math
from pathlib import Path
import re

import osmium
from opencc import OpenCC
from shapely import Point, STRtree, prepare
from shapely.geometry import shape

REGIONS = dict(zip(
    "anhui beijing chongqing fujian gansu guangdong guangxi guizhou hainan hebei heilongjiang henan hong-kong hubei hunan inner-mongolia jiangsu jiangxi jilin liaoning macau ningxia qinghai shaanxi shandong shanghai shanxi sichuan tianjin tibet xinjiang yunnan zhejiang taiwan".split(),
    "安徽 北京 重庆 福建 甘肃 广东 广西 贵州 海南 河北 黑龙江 河南 香港 湖北 湖南 内蒙古 江苏 江西 吉林 辽宁 澳门 宁夏 青海 陕西 山东 上海 山西 四川 天津 西藏 新疆 云南 浙江 台湾".split(),
    strict=True,
))
cc = OpenCC("t2s")
# Explicit map labels for previously identified OSM nodes. Keep the node geometry.
LANDMARKS = {12350722903: "老君山金顶", 793824924: "黄山光明顶", 4769140425: "三清山女神峰", 2272220538: "天涯海角"}
# Search context, not aliases for the exact same location. Coordinates stay on their OSM node.
CONTEXT = {
    2272220538: "三亚 天涯海角",
    12350722903: "洛阳 栾川 老君山", 793824924: "黄山 黄山风景区", 4769140425: "上饶 三清山",
    2050879681: "三亚 三亚湾 椰梦长廊 三亚湾椰梦长廊",
    4794910721: "拉萨 布达拉宫 布达拉宫广场",
    5588941730: "北京 景山公园 景山 万春亭", 6633180186: "北京 景山公园 景山 万春亭",
    **{i: "博尔塔拉 赛里木湖" for i in (8993503065, 8993503147, 8993503329, 8993503948)},
    **{i: "长白山 天池 长白山天池 北坡" for i in (5258261080, 5258261088, 5258261096)},
}
FEATURE = re.compile("观景|观日台|摄影台|摄影点|摄影平台|观海台|观星台|观景台|观景亭|观景塔|观日出|观鸟台|万春亭|天涯海角石刻|椰梦长廊|布达拉宫广场")
SUMMIT = re.compile("金顶|光明顶|主峰|天都峰|莲花峰|日观峰|望海峰|玉皇顶|女神峰|舍身崖|观日峰|日出峰|天文峰|白头峰|玉山主峰|日光岩|武功山|鳌太白|牛背山|峨眉山|泰山$|黄山$|华山$|太白山|五台山|贡嘎山|四姑娘山|香炉峰|仙乃日|玉龙雪山|白云峰|太平山顶|羊卓雍措|金山岭")
BLOCK = re.compile("饭店|宾馆|停车场|旅馆|商店|民宿|客栈|酒吧|饭庄|餐厅|超市|收费站|检票|索道站|游客中心|售票|酒店|军事|未开放|禁止进入|禁止入内")
def clean(value):
    return re.sub(r"[\x00-\x1f<>\u202a-\u202e\u2066-\u2069]", "", value or "").strip()[:70]


def classify(t, title, key):
    if (t.get("access") in {"no", "private", "military", "customers", "permit"} or
        t.get("military") or t.get("disused") == "yes" or t.get("abandoned") == "yes" or
        t.get("foot") == "no" or BLOCK.search(title)):
        return None
    if t.get("tourism") == "viewpoint":
        return "view"
    if not title:
        return None
    if key in LANDMARKS or (t.get("natural") == "peak" and SUMMIT.search(title)):
        return "landmark"
    if FEATURE.search(title) and not re.search("车站|营地|咖啡|商场|公厕", title) and not any(t.get(k) for k in ("shop", "bus", "highway", "railway", "office")):
        return "landmark"
    return None


def add_localities(data, places, boundaries):
    # Nearby names are search hints only, never administrative assignments.
    for group, radius in [("village", 4), ("town", 12), ("city", 30)]:
        records = places[group]
        tree = STRtree([p for p, _ in records])
        for row in data:
            lat, lon = row[3:5]
            k = math.cos(math.radians(lat))
            candidates = tree.query(Point(lon, lat), "dwithin", radius / (110 * k))
            best = radius ** 2
            label = ""
            for i in candidates:
                p, name = records[i]
                d = ((p.y - lat) * 111.2) ** 2 + ((p.x - lon) * 111.2 * k) ** 2
                if d < best and boundaries[row[1]].covers(p):
                    best, label = d, name
            if label and label not in row[8].split() and label not in row[7]:
                row[8] = (row[8] + " " + label).strip()


def run():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("index", type=Path)
    parser.add_argument("extracts", type=Path, nargs="+")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    boundaries = []
    for f in json.loads(args.index.read_text("utf-8"))["features"]:
        key = f["properties"]["id"]
        if key in REGIONS:
            polygon = shape(f["geometry"])
            prepare(polygon)
            boundaries.append((polygon, REGIONS[key]))
    # Extract boundaries overlap. Prefer the smaller region when more than one covers a node.
    boundaries.sort(key=lambda pair: pair[0].area)
    assert len(boundaries) == len(REGIONS)
    data, dates, seen = [], set(), set()
    places = collections.defaultdict(list)
    for file in args.extracts:
        nodes = osmium.FileProcessor(str(file), osmium.osm.NODE).with_filter(
            osmium.filter.KeyFilter("tourism", "natural", "name", "name:zh"))
        dates.add(nodes.header.get("osmosis_replication_timestamp")[:10])
        for n in nodes:
            t = n.tags
            place = t.get("place")
            if place in {"city", "town", "village"}:
                nearby = clean(t.get("name:zh-Hans") or t.get("name:zh") or t.get("name"))
                if nearby and len(nearby) <= 24:
                    places[place].append((Point(n.location.lon, n.location.lat), nearby))
            if not (t.get("tourism") or t.get("natural") == "peak" or n.id in LANDMARKS or
                    re.search("观|觀|摄影|攝影|万春亭|天涯海角|椰梦|布达拉宫广场", t.get("name", ""))):
                continue
            raw = clean(t.get("name:zh-Hans") or t.get("name:zh") or t.get("name"))
            name = cc.convert(raw)
            kind = classify(t, name, n.id)
            if not kind:
                continue
            lon, lat = round(n.location.lon, 6), round(n.location.lat, 6)
            point = Point(lon, lat)
            region = next((s for poly, s in boundaries if poly.covers(point)), None)
            # The volcano node lies in the crater lake, not on its viewing rim.
            if not region or (lat, lon) in seen or n.id == 310552327:
                continue
            seen.add((lat, lon))
            alias = [raw, cc.convert(clean(t.get("alt_name"))), clean(t.get("name:en"))]
            title = LANDMARKS.get(n.id, name or clean(t.get("name:en")))
            if title != name:
                alias.append(name)
            aliases = "|".join(dict.fromkeys(a for a in alias if a and a != title))
            data.append([n.id, region, title or "未命名观景点", lat, lon, kind, aliases, CONTEXT.get(n.id, ""), ""])
        print(file.name, len(data), flush=True)
    add_localities(data, places, {region: poly for poly, region in boundaries})
    for row in data:
        row[8] = cc.convert(row[8])
    counts = collections.Counter(row[1] for row in data)
    print(counts, sorted(dates), collections.Counter(row[5] for row in data))
    if set(counts) != set(REGIONS.values()) or not all(dates):
        raise ValueError("Incomplete national extract")
    rows = [json.dumps(d, ensure_ascii=False, separators=(",", ":")) for d in sorted(data)]
    args.output.write_text('{"source":"OpenStreetMap","license":"ODbL-1.0","date":"' + min(dates) +
                           '","rows":[\n' + ",\n".join(rows) + '\n]}\n', encoding="utf-8", newline="\n")


if __name__ == "__main__":
    run()
