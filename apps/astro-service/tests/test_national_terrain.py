import json

import numpy as np
import pytest
import rasterio
from rasterio.transform import from_origin

from app.terrain_dem import TerrainDemService
from app.terrain_region import TerrainRegionRequest, query_region
from scripts import national_dem as dem


@pytest.fixture(scope="module")
def mirror(tmp_path_factory):
    root = tmp_path_factory.mktemp("dem") / "national"
    (root / "tiles").mkdir(parents=True)
    folder = root / "glo30-20260101T010203"
    folder.mkdir()
    items = {}
    for lon, lat, width in [(110, 33, 3600), (111, 33, 3600), (123, 51, 2400)]:
        name = f"Copernicus_DSM_COG_10_N{lat}_00_E{lon}_00_DEM"
        item = dict(etag="a"*32, width=width)
        path = dem.object_path(root, name, item)
        values = np.full((3600, width), 800, dtype="float32")
        if lon == 111:
            values[1700, 1800] = 120
            values[1799:1802, 1849:1852] = 1450
        if lon == 110:
            values[:] = 700
        transform = from_origin(lon-0.5/width, lat+1+0.5/3600, 1/width, 1/3600)
        with rasterio.open(path, "w", driver="GTiff", crs="EPSG:4326", count=1,
                           width=width, height=3600, dtype="float32", compress="deflate",
                           tiled=True, transform=transform) as writer:
            writer.write(values, 1)
        assert dem.validate(path, name) == width
        item.update(size=path.stat().st_size, sha256=dem.digest(path))
        dem.atomic_write(path.with_suffix(".json"), json.dumps(item))
        items[name] = item
    dem.build_vrt(folder, items, [(111.5, 33.5), (123.5, 51.5)])
    dem.switch(root, folder.name)
    service = TerrainDemService(root.parent / "current/legacy.tif", root.parent / "current/metadata.json")
    try:
        yield service, root, items
    finally:
        service.close()


def region(service, lon, lat=33.5):
    return query_region(service, TerrainRegionRequest(latitudeWgs84=lat, longitudeWgs84=lon))


def test_native_extrema_rays_and_cache(mirror):
    service, _, _ = mirror
    r = region(service, 111.5)
    assert r.available and service.health_state().available
    assert r.elevationMeters == 800 and r.minElevation1km == 800
    assert r.minElevation5km == 120 and r.maxElevation5km == 1450
    scene = r.landscape
    assert scene.valleyBearing == 0 and scene.ridgeBearing == 90
    assert scene.valley["z"] == 120 and scene.profile[200] == 800
    assert len(scene.grid) == 101**2 and len(scene.profile) == 401
    assert len(scene.horizon) == 360 and scene.horizon[90] > 20 and scene.horizon[270] < 0
    assert scene.relief20km >= 650
    assert region(service, 111.5) is r
    assert region(service, 111.5003) is not r


def test_seams_high_latitude_and_missing_coverage(mirror):
    service, _, _ = mirror
    r = region(service, 110.9998)
    assert r.elevationMeters == 700 and r.maxElevation5km == 800
    assert None not in r.landscape.horizon
    high = region(service, 123.5, 51.5)
    assert high.elevationMeters == 800 and None not in high.landscape.horizon
    edge = region(service, 111.9)
    assert edge.available and edge.landscape.horizon[90] is None
    assert edge.landscape.horizon[270] is not None and edge.landscape.relief20km is None
    assert not region(service, 111.999).available
    assert not region(service, 118.0).available
    assert service.coverage_for_coordinate(33.5, 111.5).coveredByActiveDataset
    assert not service.coverage_for_coordinate(33.5, 118.0).coveredByActiveDataset


def test_resume_and_failed_activation(mirror, tmp_path):
    _, root, items = mirror
    name, item = next(iter(items.items()))
    assert dem.fetch_tile(root, name, item) == item
    with pytest.raises(ValueError):
        dem.check_inventory(items)
    pointer = (root / "active").read_text()
    with pytest.raises(ValueError):
        dem.switch(root, "glo30-123T123")
    assert (root / "active").read_text() == pointer
    folder = tmp_path / pointer
    folder.mkdir()
    (folder / "inventory.json").write_text("{}")
    dem.switch(tmp_path, pointer)
    dem.switch(tmp_path, (tmp_path / "previous").read_text())
    assert (tmp_path / "active").read_text() == "legacy"


def test_offline_prepare_sample_activate_and_rollback(mirror, tmp_path, monkeypatch):
    import sys
    import types
    import shutil
    import hashlib

    _, root, items = mirror
    store = tmp_path / "national"
    shutil.copytree(root / "tiles", store / "tiles")
    monkeypatch.setattr(dem, "catalogue", lambda workers: dict(items))
    monkeypatch.setattr(dem, "PROBES", [(111.5, 33.5), (123.5, 51.5), (110.9998, 33.5)])
    monkeypatch.setattr(dem, "MIN_TILES", len(items))
    monkeypatch.setattr(dem, "BASELINE", hashlib.sha256("\n".join(sorted(items)).encode()).hexdigest())
    monkeypatch.setattr(shutil, "disk_usage", lambda _: types.SimpleNamespace(free=10**12))
    if sys.platform == "win32":
        monkeypatch.setitem(sys.modules, "fcntl", types.SimpleNamespace(LOCK_EX=1, LOCK_NB=2,
                                                                     flock=lambda *args: None))

    def command(*args):
        monkeypatch.setattr(sys, "argv", ["national_dem", "--root", str(store), *args])
        dem.main()

    command("prepare")
    assert (store / "pending").exists() and not (store / "active").exists()
    command("sample", "--point", "33.5", "111.5")
    command("activate")
    assert not (store / "pending").exists()
    command("verify")
    command("rollback")
    assert (store / "active").read_text() == "legacy"
    command("rollback")
    next((store / "tiles").glob("*.tif")).write_bytes(b"invalid tile")
    with pytest.raises(ValueError, match="Corrupt file"):
        command("verify")
