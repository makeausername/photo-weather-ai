"""Operator-only Copernicus GLO-30 mirror. No network access in the request path."""
import argparse
import concurrent.futures
from datetime import datetime, timezone
import hashlib
import json
import math
from pathlib import Path
import re
import shutil
import time
from urllib.parse import urlencode
from urllib.request import Request, urlopen
import xml.etree.ElementTree as ET

import numpy as np
import rasterio

BUCKET = "https://copernicus-dem-30m.s3.amazonaws.com"
WEST, SOUTH, EAST, NORTH = 72, 3, 137, 55  # buffered planning rectangle, not a boundary
NAME = re.compile(r"Copernicus_DSM_COG_10_N(\d{2})_00_E(\d{3})_00_DEM")
# A missing ocean tile is normal. Require at least the observed public catalogue.
MIN_TILES = 2504
BASELINE = "b3aec7043b4ad0e41755240351d3ff8412adcc8ac3d470021cfdb589115e2784"
SIZE = 3600
NODATA = -32768


def retry(fn, *args):
    for attempt in range(5):
        try:
            return fn(*args)
        except (OSError, ValueError, ET.ParseError) as exc:
            if attempt == 4:
                raise
            print(f"Retry {attempt+1}: {exc}", flush=True)
            time.sleep(2 ** attempt)


def list_row(lat):
    prefix = f"Copernicus_DSM_COG_10_N{lat:02}_00_E"
    args = {"list-type": 2, "prefix": prefix, "start-after": f"{prefix}{WEST-1:03}_99"}
    row = {}
    while True:
        with urlopen(BUCKET + "/?" + urlencode(args), timeout=60) as response:
            doc = ET.parse(response)
        for obj in doc.findall("{*}Contents"):
            key = obj.findtext("{*}Key")
            name = key.split("/")[0]
            match = NAME.fullmatch(name)
            if not match:
                continue
            lon = int(match[2])
            if lon >= EAST:
                return row
            if lon >= WEST and key == f"{name}/{name}.tif":
                tag = obj.findtext("{*}ETag").strip('"')
                if not re.fullmatch(r"[0-9a-f]{32}(-\d+)?", tag):
                    raise ValueError("invalid object tag")
                row[name] = {"size": int(obj.findtext("{*}Size")), "etag": tag}
        if doc.findtext("{*}IsTruncated") == "false":
            return row
        args.pop("start-after", None)
        args["continuation-token"] = doc.findtext("{*}NextContinuationToken")


def catalogue(workers):
    items = {}
    with concurrent.futures.ThreadPoolExecutor(workers) as pool:
        for row in pool.map(lambda lat: retry(list_row, lat), range(SOUTH, NORTH)):
            items.update(row)
    check_inventory(items)
    return items


def check_inventory(items):
    fingerprint = hashlib.sha256("\n".join(sorted(items)).encode()).hexdigest()
    if len(items) == MIN_TILES and fingerprint != BASELINE:
        raise ValueError("Changed public tile footprint. Review before import.")
    if len(items) < MIN_TILES:
        raise ValueError(f"Incomplete public inventory: {len(items)} < {MIN_TILES}")


def object_path(root, name, item):
    return root / "tiles" / f"{name}.{item['etag']}.tif"


def digest(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def validate(path, name):
    lat, lon = map(int, NAME.fullmatch(name).groups())
    with rasterio.open(path) as src:
        if (src.crs is None or src.crs.to_epsg() != 4326 or src.count != 1 or
                src.height != SIZE or src.width not in (SIZE, 2400) or
                src.dtypes[0] != "float32" or not src.transform.is_rectilinear or
                not math.isclose(src.transform.a, 1 / src.width, abs_tol=1e-10) or
                not math.isclose(src.transform.e, -1 / SIZE, abs_tol=1e-10) or
                not np.allclose(src.xy(0, 0), [lon, lat + 1], rtol=0, atol=1e-7)):
            raise ValueError(f"Invalid tile geometry: {name}")
        for _, window in src.block_windows(1):
            z = src.read(1, window=window, masked=True)
            if (np.ma.getmaskarray(z).any() or not np.isfinite(z.data).all() or
                    z.data.min() < -500 or z.data.max() > 9000):
                raise ValueError(f"Invalid samples: {name}")
        return src.width


def fetch_tile(root, name, item):
    path = object_path(root, name, item)
    stamp = path.with_suffix(".json")
    if path.is_file() and stamp.is_file() and path.stat().st_size == item["size"]:
        try:
            info = json.loads(stamp.read_text())
            if (info["etag"] == item["etag"] and info["size"] == item["size"] and
                    info["width"] in (SIZE, 2400) and digest(path) == info["sha256"]):
                return info
        except (ValueError, KeyError, TypeError):
            pass
    tmp = path.with_suffix(".part")
    request = Request(f"{BUCKET}/{name}/{name}.tif", headers={"If-Match": '"'+item["etag"]+'"'})
    with urlopen(request, timeout=120) as response, tmp.open("wb") as output:
        if response.headers.get("ETag", "").strip('"') != item["etag"]:
            raise ValueError(f"Source changed: {name}")
        shutil.copyfileobj(response, output, length=1024 * 1024)
    if tmp.stat().st_size != item["size"]:
        raise ValueError(f"Truncated: {name}")
    if "-" not in item["etag"]:
        with tmp.open("rb") as stream:
            if hashlib.file_digest(stream, lambda: hashlib.md5(usedforsecurity=False)).hexdigest() != item["etag"]:
                raise ValueError(f"Transfer checksum mismatch: {name}")
    info = dict(item, width=validate(tmp, name), sha256=digest(tmp))
    tmp.replace(path)
    atomic_write(stamp, json.dumps(info))
    return info


def atomic_write(path, data):
    tmp = path.with_suffix(".tmp")
    tmp.write_text(data, encoding="utf8")
    tmp.replace(path)


PROBES = [(111.64, 33.72), (118.16, 30.13), (87.62, 43.82), (91.13, 29.65),
          (126.64, 45.75), (110.33, 20.02), (121.5, 25.05), (114.17, 22.3)]


def build_vrt(folder, items, probes=PROBES):
    """Register pixel centres (PixelIsPoint), including narrower high-latitude tiles."""
    width, height = (EAST-WEST)*SIZE, (NORTH-SOUTH)*SIZE
    vrt = ET.Element("VRTDataset", rasterXSize=str(width), rasterYSize=str(height))
    ET.SubElement(vrt, "SRS").text = "EPSG:4326"
    step = 1 / SIZE
    ET.SubElement(vrt, "GeoTransform").text = f"{WEST-step/2}, {step}, 0, {NORTH+step/2}, 0, {-step}"
    band = ET.SubElement(vrt, "VRTRasterBand", dataType="Float32", band="1")
    ET.SubElement(band, "NoDataValue").text = str(NODATA)
    for name, item in sorted(items.items()):
        lat, lon = map(int, NAME.fullmatch(name).groups())
        source = ET.SubElement(band, "SimpleSource", resampling="bilinear")
        filename = object_path(Path(".."), name, item)
        ET.SubElement(source, "SourceFilename", relativeToVRT="1").text = filename.as_posix()
        ET.SubElement(source, "SourceBand").text = "1"
        ET.SubElement(source, "SourceProperties", RasterXSize=str(item["width"]),
                      RasterYSize=str(SIZE), DataType="Float32")
        # Pixel centres coincide at the western edge even when source spacing is 1.5".
        ET.SubElement(source, "SrcRect", xOff=str(0.5 - item["width"]/(2*SIZE)), yOff="0", xSize=str(item["width"]), ySize=str(SIZE))
        ET.SubElement(source, "DstRect", xOff=str((lon-WEST)*SIZE), yOff=str((NORTH-lat-1)*SIZE),
                      xSize=str(SIZE), ySize=str(SIZE))
    out = folder / "terrain.vrt"
    atomic_write(out, ET.tostring(vrt, encoding="unicode"))
    with rasterio.open(out) as src:
        if src.width != width or src.height != height:
            raise ValueError("VRT dimensions mismatch")
        for lon, lat in probes:
            if next(src.sample([(lon, lat)]))[0] == NODATA:
                raise ValueError(f"Missing coverage at {lon}, {lat}")
    meta = dict(datasetName="Copernicus DEM GLO-30", sourceName="Copernicus GLO-30 Public COG",
                datasetVersion=folder.name, crs="EPSG:4326", verticalDatum="EGM2008", verticalUnit="meter",
                width=width, height=height, noDataValue=NODATA, tileCount=len(items),
                checksumSha256=digest(out), importedAt=datetime.now(timezone.utc).isoformat(),
                bounds=dict(west=WEST, north=NORTH, east=EAST, south=SOUTH),
                resolution=dict(xDegrees=step, yDegrees=step, approximateMeters=30))
    atomic_write(folder / "metadata.json", json.dumps(meta))
    atomic_write(folder / "inventory.json", json.dumps(items, sort_keys=True))


def install(root, workers, plan, prepare=False):
    items = catalogue(workers)
    total = sum(item["size"] for item in items.values())
    need = sum(item["size"] for name, item in items.items() if not object_path(root, name, item).exists())
    print(f"GLO-30: {len(items)} tiles, {total/1e9:.2f} GB, new {need/1e9:.2f} GB", flush=True)
    if plan:
        return
    if shutil.disk_usage(root).free < need + 10_000_000_000:
        raise RuntimeError("Insufficient space, allow 10 GB extra headroom")
    if (root / "active").is_file() and (root / "active").read_text().strip() != "legacy":
        active = root / (root / "active").read_text().strip()
        old = json.loads((active / "inventory.json").read_text())
        if not old.keys() <= items.keys():
            raise ValueError("Refusing to lose previously installed tiles")
    (root / "tiles").mkdir(exist_ok=True)
    with concurrent.futures.ThreadPoolExecutor(workers) as pool:
        jobs = {pool.submit(retry, fetch_tile, root, k, v): k for k, v in items.items()}
        try:
            for i, job in enumerate(concurrent.futures.as_completed(jobs), 1):
                items[jobs[job]] = job.result()
                if i % 25 == 0:
                    print(f"{i}/{len(items)} validated", flush=True)
        except BaseException:
            for job in jobs:
                job.cancel()
            raise
    version = "glo30-" + datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%f")
    folder = root / version
    folder.mkdir()
    build_vrt(folder, items, PROBES)
    probe(folder, items, PROBES)
    if prepare:
        atomic_write(root / "pending", version)
        print(f"Validated {version}. Not active.")
    else:
        switch(root, version)
        (root / "pending").unlink(missing_ok=True)


def probe(folder, items, probes):
    # Run the same calculations used by the API before changing the active pointer.
    from app.terrain_dem import TerrainDemService
    from app.terrain_region import TerrainRegionRequest, query_region
    service = TerrainDemService(folder / "terrain.vrt", folder / "metadata.json")
    service.national_tiles = frozenset(items)
    try:
        for lon, lat in probes:
            result = query_region(service, TerrainRegionRequest(latitudeWgs84=lat, longitudeWgs84=lon))
            if not result.available or not result.landscape:
                raise ValueError(f"Invalid region at {lon}, {lat}: {result.reason}")
            scene = result.landscape
            rays = sum(v is not None for v in scene.horizon)
            print(folder.name, lon, lat, result.elevationMeters, "m", result.validSampleCount, "samples",
                  scene.valleyBearing, "deg to low point", rays, "/360 directions")
    finally:
        service.close()


def switch(root, version):
    current = root / "active"
    previous = current.read_text().strip() if current.exists() else "legacy"
    if version != "legacy" and (not re.fullmatch(r"glo30-\d+T\d+", version)
                                or not (root / version / "inventory.json").exists()):
        raise ValueError("Invalid generation")
    if previous == version:
        return
    atomic_write(root / "previous", previous)
    atomic_write(current, version)
    print(f"Activated {version}, previous {previous}")


def status(root):
    version = (root / "active").read_text().strip()
    if version == "legacy":
        print("Legacy terrain selected. No national generation active.")
        return
    items = json.loads((root / version / "inventory.json").read_text())
    check_inventory(items)
    print(version, len(items), "tiles")
    for lon, lat in PROBES:
        payload = json.dumps(dict(latitudeWgs84=lat, longitudeWgs84=lon)).encode()
        request = Request("http://127.0.0.1:4100/terrain-dem/region", data=payload,
                          headers={"Content-Type": "application/json"})
        with urlopen(request, timeout=30) as response:
            region = json.load(response)
        if not region["available"] or region["datasetVersion"] != version or not region["landscape"]:
            raise ValueError(f"Region check failed at {lon}, {lat} for {version}")
        rays = sum(v is not None for v in region["landscape"]["horizon"])
        print(lon, lat, region["elevationMeters"], "m", region["validSampleCount"], "samples",
              rays, "/360 directions")


def main():
    p = argparse.ArgumentParser()
    p.add_argument("action", choices=["install", "plan", "prepare", "activate", "verify", "rollback", "status", "sample"])
    p.add_argument("--workers", type=int, choices=range(1, 9), default=4)
    p.add_argument("--point", nargs=2, type=float, metavar=("LAT", "LON"))
    p.add_argument("--root", type=Path, default=Path("/app/data/terrain-dem/national"))
    args = p.parse_args()
    root = args.root
    root.mkdir(exist_ok=True, parents=True)
    if args.action == "status":
        return status(root)
    import fcntl
    with (root / "lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if args.action in ("install", "plan", "prepare"):
            install(root, args.workers, args.action == "plan", args.action == "prepare")
        elif args.action == "rollback":
            switch(root, (root / "previous").read_text().strip())
        else:
            pending = root / "pending"
            pointer = pending if pending.exists() and args.action != "verify" else root / "active"
            if not pointer.is_file() or pointer.read_text().strip() == "legacy":
                raise SystemExit("No national dataset. Run prepare first.")
            folder = root / pointer.read_text().strip()
            meta = json.loads((folder / "metadata.json").read_text())
            items = json.loads((folder / "inventory.json").read_text())
            check_inventory(items)
            if (len(items) != meta["tileCount"] or len(items) < MIN_TILES or
                    digest(folder / "terrain.vrt") != meta["checksumSha256"]):
                raise ValueError("Invalid index")
            if args.action == "sample":
                if not args.point:
                    p.error("Provide --point LAT LON in WGS84")
                lat, lon = args.point
                return probe(folder, items, [(lon, lat)])
            for name, item in items.items():
                if digest(object_path(root, name, item)) != item["sha256"]:
                    raise ValueError(f"Corrupt file: {name}")
            print(f"Verified {len(items)} tiles in {folder.name}")
            if args.action == "activate":
                probe(folder, items, PROBES)
                switch(root, folder.name)
                pending.unlink(missing_ok=True)


if __name__ == "__main__":
    main()
