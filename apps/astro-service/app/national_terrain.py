"""Bounded, local raster reads only. Angles are estimates, not surveyed sightlines."""
from __future__ import annotations

from collections import OrderedDict
from pathlib import Path
import json
import re

from pydantic import BaseModel


class Landscape(BaseModel):
    grid: list[int] | None
    bounds: tuple[float, float, float, float]
    profile: list[int] | None
    valley: dict[str, float]
    valleyBearing: int
    ridgeBearing: int
    horizon: list[float | None]
    raySamples: int
    relief10km: float | None
    relief20km: float | None
    nearRelief: float


def national_files(base: Path):
    pointer = base / "national" / "active"
    if not pointer.exists():
        return None
    version = pointer.read_text().strip()
    if version == "legacy":
        return None
    if not re.fullmatch(r"glo30-\d+T\d+", version):
        raise ValueError("Invalid DEM generation")
    folder = pointer.parent / version
    return folder / "terrain.vrt", folder / "metadata.json"


def read_inventory(path: Path):
    return frozenset(json.loads((path.parent / "inventory.json").read_text()))


def region_cached(service, request, calculate):
    # Caller holds the raster session lock. Never cache unavailable results.
    signature = service.dataset.signature
    key = (signature, request.latitudeWgs84, request.longitudeWgs84)
    cache = service.region_cache
    if key in cache:
        cache.move_to_end(key)
        return cache[key]
    result = calculate(service, request)
    if result.available and signature:
        cache[key] = result
        if len(cache) > 64:
            cache.popitem(last=False)
    return result


def new_cache():
    return OrderedDict()


def landscape(dataset, lon, lat, elevation, geod, xs, ys, distances, values, valid):
    import numpy as np
    from rasterio.windows import Window, from_bounds

    # The 5 km circle is measured from the actual camera, not a named landmark.
    disk = valid & (distances <= 5000)
    def extreme(sign):
        extrema = disk & (sign * values == np.min(sign * values[disk]))
        index = np.argmin(np.where(extrema, distances, np.inf))
        x, y = float(xs[index]), float(ys[index])
        bearing, _, distance = geod.inv(lon, lat, x, y)
        return dict(longitude=x, latitude=y, z=round(float(values[index]), 1),
                    distance=round(distance)), round(bearing) % 360

    valley, valley_bearing = extreme(1)
    _, ridge_bearing = extreme(-1)
    nearby = values[valid & (distances <= 100)]
    near_relief = float(np.ptp(nearby)) if nearby.size else 0
    west, east = [geod.fwd(lon, lat, a, 5000)[0] for a in (270, 90)]
    south, north = [geod.fwd(lon, lat, a, 5000)[1] for a in (180, 0)]
    # One bounded native-resolution read, shared between all rays and map products.
    outer = [geod.fwd(lon, lat, a, 30500) for a in (270, 180, 90, 0)]
    win = from_bounds(outer[0][0], outer[1][1], outer[2][0], outer[3][1], dataset.transform)
    win = Window(int(win.col_off), int(win.row_off), int(win.width)+2, int(win.height)+2)
    win = win.intersection(Window(0, 0, dataset.width, dataset.height))
    if win.width * win.height > 9_000_000:
        raise ValueError("Unsupported terrain window")
    data = dataset.read(1, window=win)
    tr = dataset.window_transform(win)
    data[(data == dataset.nodata) | (data < -500) | (data > 9000)] = np.nan

    def lookup(x, y):
        i = np.floor((x - tr.c) / tr.a).astype(int)
        j = np.floor((y - tr.f) / tr.e).astype(int)
        ok = (i >= 0) & (j >= 0) & (i < data.shape[1]) & (j < data.shape[0])
        z = np.full(np.broadcast_shapes(i.shape, j.shape), np.nan)
        i, j = np.broadcast_arrays(i, j)
        z[ok] = data[j[ok], i[ok]]
        return z

    # Public display grid is generalized. Do not infer elevations from its colours.
    grid = lookup(np.linspace(west, east, 101)[None, :], np.linspace(north, south, 101)[:, None])
    offset = np.linspace(-5000, 5000, 401)
    px, py, _ = geod.fwd(np.full(401, lon), np.full(401, lat),
                          np.full(401, float(valley_bearing)), offset)
    profile = lookup(px, py)
    # True north, clockwise. Near field every 30 m, then 90/150 m.
    radii = np.r_[np.arange(60, 5010, 30), np.arange(5040, 15000, 90), np.arange(15000, 30001, 150)]
    az, d = np.meshgrid(np.arange(360, dtype=float), radii.astype(float), indexing="ij")
    x, y, _ = geod.fwd(np.full(d.shape, lon), np.full(d.shape, lat), az, d)
    z = lookup(x, y)
    # Standard terrestrial refraction approximation k=0.13, camera 1.6 m above surface.
    angles = np.degrees(np.arctan2(z - elevation - 1.6 - 0.87*d*d/(2*6371000), d))
    peaks = angles.max(axis=1)  # NaN on any gap: never call that direction clear.
    def relief(radius):
        sector = z[:, radii <= radius]
        return round(float(np.ptp(sector)), 1) if np.isfinite(sector).all() else None

    return Landscape(
        grid=(np.rint(grid/25)*25).astype(int).ravel().tolist() if np.isfinite(grid).all() else None,
        bounds=(south, west, north, east),
        profile=np.rint(profile).astype(int).tolist() if np.isfinite(profile).all() else None,
        valley=valley, valleyBearing=valley_bearing, ridgeBearing=ridge_bearing,
        horizon=[round(float(h), 2) if np.isfinite(h) else None for h in peaks],
        raySamples=len(radii), relief10km=relief(10000), relief20km=relief(20000),
        nearRelief=round(near_relief, 1),
    )
