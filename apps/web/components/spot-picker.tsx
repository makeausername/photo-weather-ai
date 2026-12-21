"use client";
import { groupSpots } from "./spot-groups";
import { Fragment, useEffect, useMemo, useState } from "react";
import { findSpots, getLibrary, datasetPath, type SpotLibrary } from "./spot-library";
import { distanceLabel, provinces, scenes, type PhotoScene } from "./position-tools";
import type { SelectedLocation } from "./selected-location";

export function SpotPicker({
  keyword,
  area,
  location,
  browse,
  onPick,
  onAnchor,
  onFilterChange,
  onBrowse,
}: {
  keyword: string;
  area: string;
  location: SelectedLocation | null;
  browse: boolean;
  onAnchor: (point: SelectedLocation | null) => void;
  onPick: (point: SelectedLocation) => void;
  onFilterChange: () => void;
  onBrowse: () => void;
}) {
  const [library, set] = useState<SpotLibrary>(),
    [error, warn] = useState(false),
    [retry, again] = useState(0);
  const [scene, filter] = useState<PhotoScene | "">("");
  const [region, narrow] = useState(
    area === "near" || provinces.some((p) => p.code === area) ? area : "",
  );
  const [limit, more] = useState(8);
  useEffect(() => {
    let current = true;
    void getLibrary()
      .then((db) => {
        if (current) set(db);
      })
      .catch(() => {
        if (current) warn(true);
      });
    return () => {
      current = false;
    };
  }, [retry]);
  const scope = browse ? region : area;
  const items = useMemo(
    () =>
      library
        ? findSpots(library, { keyword, area: scope, near: location, scene: browse ? scene : "" })
        : [],
    [library, scope, keyword, location, browse, scene],
  );
  useEffect(() => {
    const first = items[0];
    const relevant = items.filter((item) => item.score >= 78);
    onAnchor(
      !browse &&
        keyword.length >= 2 &&
        first &&
        first.score >= 78 &&
        relevant.every((item) => item.region === first.region)
        ? first.point
        : null,
    );
    return () => onAnchor(null);
  }, [items, browse, keyword, onAnchor]);
  useEffect(() => more(8), [scene, scope, keyword, browse]);
  const groups = useMemo(() => groupSpots(items), [items]);
  if (error)
    return (
      <div className="pw-scope">
        机位库未加载，可继续在线查询。
        <button
          type="button"
          onClick={() => {
            warn(false);
            again((v) => v + 1);
          }}
        >
          重试
        </button>
      </div>
    );
  if (!library) return <p role="status">正在读取全国机位库…</p>;
  if (!browse && !items.length) return null;
  const card = ({
    point,
    scene: category,
    related,
    neighbor,
    localities,
    kind,
  }: (typeof items)[number]) => (
    <button type="button" className="pw-spot" key={point.id} onClick={() => onPick(point)}>
      <span>
        <strong>{point.name}</strong>
        <small>
          {point.dataStatus === "verified"
            ? "人工核验"
            : related
              ? "周边参考"
              : kind === "view"
                ? "观景点"
                : "地标参考"}{" "}
          · {scenes[category]}
        </small>
      </span>
      <span>
        {point.province}
        {neighbor || localities
          ? " · 邻近 " + (neighbor ? neighbor.split(" ").slice(0, 2).join(" ") : localities)
          : ""}
        {location && " · 距当前机位 " + distanceLabel(location, point)}
      </span>
      <span>
        {point.latitudeWgs84.toFixed(5)}, {point.longitudeWgs84.toFixed(5)} · WGS84
      </span>
    </button>
  );
  return (
    <section className="pw-library" aria-label="全国摄影机位库">
      <header>
        <strong>摄影机位库</strong>
        <span>{items.length.toLocaleString("zh-CN")} 个候选</span>
      </header>
      {browse && <p>输入关键词即可筛选。退出机位库后，可用在线服务查询。</p>}
      {browse && (
        <div className="pw-pair">
          <select
            value={region}
            aria-label="机位库区域"
            onChange={(e) => {
              onFilterChange();
              narrow(e.target.value);
            }}
          >
            <option value="">全国 · {library.regions.size} 个地区</option>
            {location && <option value="near">机位周边 10 km</option>}
            {provinces.map((p) => (
              <option key={p.code} value={p.code}>
                {p.name} · {library.regions.get(p.code)?.length ?? 0}
              </option>
            ))}
          </select>
          <select
            value={scene}
            aria-label="机位库场景"
            onChange={(e) => {
              onFilterChange();
              filter(e.target.value as PhotoScene | "");
            }}
          >
            <option value="">全部场景</option>
            {Object.entries(scenes).map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </div>
      )}
      {!items.length && <p>此范围未匹配，试试缩短名称、扩大地区或在地图选点。</p>}
      {groups.slice(0, browse ? limit : 3).map(({ primary, nearby }) => (
        <Fragment key={primary.point.id}>
          {card(primary)}
          {!!nearby.length && (
            <details className="pw-cluster">
              <summary>相邻同名点 · 另有 {nearby.length} 处</summary>
              {nearby.map(card)}
            </details>
          )}
        </Fragment>
      ))}
      {groups.length > (browse ? limit : 3) && (
        <button
          className="pw-more"
          type="button"
          onClick={() => (browse ? more(limit + 12) : onBrowse())}
        >
          {browse ? "再显示 12 个" : "展开机位库"}
        </button>
      )}
      <p>
        分区为近似范围。人工核验标识仅适用于对应点位。请核对可达性及现场规定。
        <br />
        <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">
          © OpenStreetMap 贡献者
        </a>{" "}
        ·{" "}
        <a href={datasetPath} download>
          ODbL 1.0 数据
        </a>
      </p>
    </section>
  );
}
