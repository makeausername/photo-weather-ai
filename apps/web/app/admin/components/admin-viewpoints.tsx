"use client";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { checkViewpointRegion, type Viewpoint, type ViewpointReview } from "@photo-weather/shared";
import {
  getBaseLibrary,
  asViewpoint,
  fold,
  type SpotLibrary,
} from "../../../components/spot-library";
import {
  distanceMeters,
  parsePoint,
  scenes,
  provinces,
  inferScene,
} from "../../../components/position-tools";
import { TerrainCheck } from "../../../components/position-check";
import { useAdminPreview, useAdminRequest } from "./admin-data-context";
import "./viewpoints.css";

type State = ViewpointReview["state"];
type Entry = { id: string; point: Viewpoint; original?: Viewpoint; review?: ViewpointReview };
const states = { draft: "待核验", verified: "已核验", hidden: "已停用", reset: "已恢复" };
const actions = {
  draft: "保存草稿",
  verified: "核验并发布",
  hidden: "停用机位",
  reset: "恢复原始点位",
};
const route = "/admin/viewpoints";
const empty: Viewpoint = {
  name: "",
  province: "",
  latitude: 0,
  longitude: 0,
  scene: "general",
  aliases: "",
};
function describe(p: Viewpoint) {
  return (
    p.province +
    " · " +
    scenes[p.scene] +
    " · " +
    p.latitude.toFixed(6) +
    ", " +
    p.longitude.toFixed(6)
  );
}
function current(e: Entry) {
  if (e.review?.hidden) return null;
  return e.review?.published ?? e.original ?? null;
}
export function AdminViewpoints() {
  const request = useAdminRequest(),
    preview = useAdminPreview();
  const [base, setBase] = useState<SpotLibrary>(),
    [reviews, setReviews] = useState<ViewpointReview[]>([]);
  const [error, warn] = useState(""),
    [retry, reload] = useState(0);
  const [query, search] = useState(""),
    [area, region] = useState(""),
    [status, filter] = useState(""),
    [limit, more] = useState(20);
  const [entry, edit] = useState<Entry>(),
    [notice, say] = useState("");
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const c = new AbortController();
    warn("");
    void Promise.all([
      getBaseLibrary(),
      preview
        ? Promise.resolve({ rows: [] })
        : request<{ rows: ViewpointReview[] }>(route, { signal: c.signal, cache: "no-store" }),
    ])
      .then(([library, changes]) => {
        if (!c.signal.aborted) {
          setBase(library);
          setReviews(changes.rows);
        }
      })
      .catch((e) => {
        if (!c.signal.aborted) warn(e instanceof Error ? e.message : "机位读取失败。");
      });
    return () => c.abort();
  }, [preview, request, retry]);
  const entries = useMemo(() => {
    const originals = new Map(base?.all.map((s) => [s.point.id, asViewpoint(s)]));
    const rows: Entry[] = reviews.map((review) => {
      const original = originals.get(review.id);
      originals.delete(review.id);
      return {
        id: review.id,
        original,
        review,
        point: review.state === "reset" && original ? original : review.point,
      };
    });
    for (const [id, original] of originals) rows.push({ id, point: original, original });
    return rows;
  }, [base, reviews]);
  const matches = useMemo(() => {
    const q = fold(query);
    return entries.filter((e) => {
      const p = e.point;
      if (area && p.province !== area) return false;
      if (status && (e.review?.state ?? "base") !== status) return false;
      return (
        !q ||
        fold(
          [p.name, p.aliases, p.province, e.original?.name, e.review?.published?.name, e.id].join(
            " ",
          ),
        ).includes(q)
      );
    });
  }, [query, area, status, entries]);
  useEffect(() => more(20), [query, status, area]);
  function back() {
    edit(undefined);
    requestAnimationFrame(() => list.current?.focus());
  }
  if (error)
    return (
      <section className="ops-card" role="alert">
        {error} <button onClick={() => reload((v) => v + 1)}>重新加载</button>
      </section>
    );
  if (!base) return <p role="status">读取机位库和核验记录…</p>;
  if (entry)
    return (
      <ReviewEditor
        entry={entry}
        done={(r) => {
          setReviews((old) => [r, ...old.filter((a) => a.id !== r.id)]);
          say(
            (r.state === "reset" ? entry.original?.name : r.point.name) +
              " · " +
              states[r.state] +
              (r.state === "draft" ? "，公开版本未改变。" : "，前台重新打开机位库后生效。"),
          );
          back();
        }}
        cancel={back}
      />
    );
  const pending = reviews.filter((r) => r.state === "draft").length;
  return (
    <div className="vp-admin" tabIndex={-1} ref={list}>
      <section className="ops-card">
        <div className="vp-head">
          <div>
            <h2>全国机位库</h2>
            <p>
              {entries.length.toLocaleString("zh-CN")} 条记录 ·{" "}
              {reviews.filter((r) => r.published && !r.hidden).length} 处公开核验点 · {pending}{" "}
              条待核验
            </p>
          </div>
          {!preview && (
            <button
              className="vp-primary"
              onClick={() => {
                say("");
                edit({ id: "custom:" + crypto.randomUUID(), point: empty });
              }}
            >
              新增机位
            </button>
          )}
        </div>
        <div className="vp-filters">
          <label>
            查找机位
            <input
              type="search"
              placeholder="名称、别名或节点 ID"
              maxLength={80}
              value={query}
              onChange={(e) => search(e.target.value)}
            />
          </label>
          <label>
            所在地区
            <select value={area} onChange={(e) => region(e.target.value)}>
              <option value="">全国</option>
              {provinces.map((r) => (
                <option key={r.code}>{r.name}</option>
              ))}
            </select>
          </label>
          <label>
            核验状态
            <select value={status} onChange={(e) => filter(e.target.value)}>
              <option value="">全部状态</option>
              <option value="base">原始参考</option>
              {Object.entries(states).map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        </div>
        {notice && (
          <p role="status" className="vp-note">
            {notice}
          </p>
        )}
        <p>找到 {matches.length} 个机位 · 坐标为 WGS84 纬度、经度</p>
        {matches.slice(0, limit).map((e) => (
          <button
            key={e.id}
            className="vp-item"
            onClick={() => {
              say("");
              edit(e);
            }}
          >
            <span>
              <strong>{e.point.name}</strong>
              <small>{describe(e.point)}</small>
            </span>
            <span data-state={e.review?.state}>
              {e.review ? states[e.review.state] : "原始参考"} ›
            </span>
          </button>
        ))}
        {!matches.length && <p>没有匹配记录，请调整关键词或筛选范围。</p>}
        {limit < matches.length && (
          <button onClick={() => more((n) => n + 30)}>再显示 30 条</button>
        )}
        <p>
          原始参考数据 ©{" "}
          <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">
            OpenStreetMap 贡献者
          </a>{" "}
          · ODbL 1.0
        </p>
      </section>
    </div>
  );
}

function ReviewEditor({
  entry,
  done,
  cancel,
}: {
  entry: Entry;
  done: (r: ViewpointReview) => void;
  cancel: () => void;
}) {
  const request = useAdminRequest(),
    preview = useAdminPreview();
  const [p, set] = useState(entry.point),
    [lat, setLat] = useState(p.latitude ? String(p.latitude) : ""),
    [lon, setLon] = useState(p.longitude ? String(p.longitude) : "");
  const [note, explain] = useState(""),
    [pending, confirm] = useState<State>(),
    [busy, saving] = useState(false),
    [error, warn] = useState("");
  const top = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    top.current?.focus();
  }, []);
  const active = current(entry);
  const point = { ...p, name: p.name.trim(), latitude: Number(lat), longitude: Number(lon) };
  const valid =
    point.latitude >= 3 && point.latitude <= 55 && point.longitude >= 72 && point.longitude <= 137;
  const position = valid
    ? {
        ...parsePoint(point.latitude + "," + point.longitude, "lat", "WGS84", p.name),
        scene: p.scene,
        sceneLocked: true,
      }
    : null;
  const shift =
    position && active
      ? distanceMeters(position, {
          latitudeWgs84: active.latitude,
          longitudeWgs84: active.longitude,
        })
      : null;
  const base = entry.original;
  const ready = valid && !!point.name && !!point.province;
  const region = valid && point.province ? checkViewpointRegion(point) : null;
  const suggested = inferScene(p.name);
  const dirty =
    note !== "" ||
    (Object.keys(point) as (keyof Viewpoint)[]).some((key) => point[key] !== entry.point[key]);
  const leaveMessage = "机位修改尚未保存。确定放弃修改并离开吗？";
  const confirmation = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (pending) confirmation.current?.focus();
  }, [pending]);
  useEffect(() => {
    if (!dirty || preview) return;
    function unload(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    function guard(event: MouseEvent) {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        event.altKey
      )
        return;
      const link =
        event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
      if (
        !link ||
        link.target === "_blank" ||
        link.download ||
        link.getAttribute("href")?.startsWith("#")
      )
        return;
      if (!window.confirm(leaveMessage)) {
        event.preventDefault();
        event.stopPropagation();
      }
    }
    window.addEventListener("beforeunload", unload);
    document.addEventListener("click", guard, true);
    return () => {
      window.removeEventListener("beforeunload", unload);
      document.removeEventListener("click", guard, true);
    };
  }, [dirty, preview]);
  async function save(state: State) {
    if (preview || busy) return;
    if (state === "verified" && (!ready || region?.conflict)) return;
    warn("");
    if (state !== "draft" && note.trim().length < 4) {
      warn("请填写至少四个字的核验依据或操作原因。");
      return;
    }
    if (state !== "draft" && pending !== state) {
      confirm(state);
      return;
    }
    saving(true);
    try {
      const saved = await request<ViewpointReview>(route, {
        method: "PATCH",
        body: JSON.stringify({
          id: entry.id,
          revision: entry.review?.revision ?? 0,
          state,
          point: state === "reset" ? base : state === "hidden" ? entry.point : point,
          note,
          confirmed: pending === state,
        }),
      });
      done(saved);
    } catch (e) {
      warn(e instanceof Error ? e.message : "保存失败，请刷新后重试。");
      confirm(undefined);
    } finally {
      saving(false);
    }
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (ready && !pending) void save("draft");
  }
  return (
    <div className="vp-admin">
      <div className="vp-head">
        <button
          disabled={busy}
          onClick={() => {
            if (!dirty || window.confirm(leaveMessage)) cancel();
          }}
        >
          ‹ 返回列表
        </button>
        <small aria-live="polite">
          {dirty ? "修改未保存" : entry.review ? "记录版本 " + entry.review.revision : "尚未核验"}
        </small>
      </div>
      <div className="vp-grid">
        <form
          className="ops-card"
          onSubmit={submit}
          onChange={() => {
            confirm(undefined);
            warn("");
          }}
        >
          <h2 ref={top} tabIndex={-1}>
            {entry.point.name ? "纠错与核验" : "新增摄影机位"}
          </h2>
          <p>只录入可公开的自采或已授权信息。请勿复制商业地图数据或填写私人位置。</p>
          <fieldset disabled={busy || preview}>
            <label>
              机位名称
              <input
                required
                maxLength={80}
                value={p.name}
                onChange={(e) => set({ ...p, name: e.target.value })}
              />
            </label>
            <div className="vp-pair">
              <label>
                省级地区
                <select
                  required
                  value={p.province}
                  onChange={(e) => set({ ...p, province: e.target.value })}
                >
                  <option value="">请选择</option>
                  {provinces.map((r) => (
                    <option key={r.code}>{r.name}</option>
                  ))}
                </select>
              </label>
              <label>
                拍摄场景
                <select
                  value={p.scene}
                  onChange={(e) => set({ ...p, scene: e.target.value as Viewpoint["scene"] })}
                >
                  {Object.entries(scenes).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {suggested !== "general" && suggested !== p.scene && (
              <button
                type="button"
                onClick={() => {
                  set({ ...p, scene: suggested });
                  confirm(undefined);
                  warn("");
                }}
              >
                采用名称建议 · {scenes[suggested]}
              </button>
            )}
            <div className="vp-pair">
              <label>
                WGS84 纬度
                <input
                  type="number"
                  inputMode="decimal"
                  required
                  min={3}
                  max={55}
                  step="any"
                  value={lat}
                  onChange={(e) => setLat(e.target.value)}
                />
              </label>
              <label>
                WGS84 经度
                <input
                  type="number"
                  inputMode="decimal"
                  required
                  min={72}
                  max={137}
                  step="any"
                  value={lon}
                  onChange={(e) => setLon(e.target.value)}
                />
              </label>
            </div>
            {lat && lon && !valid && <p role="alert">请核对经纬度顺序和国内坐标范围。</p>}
            {region?.message && (
              <p role={region.conflict ? "alert" : "status"}>
                {region.message}
                {region.conflict && "可存草稿，修正后才能发布。"}
              </p>
            )}
            {region?.conflict && region.matches.length === 1 && (
              <button
                type="button"
                onClick={() => {
                  set({ ...p, province: region.matches[0]! });
                  confirm(undefined);
                  warn("");
                }}
              >
                改为{region.matches[0]}
              </button>
            )}
            {valid && (
              <p className="vp-compare" aria-live="polite">
                {point.province || "未选地区"} · {scenes[p.scene]}
                {shift !== null &&
                  " · 距公开位置 " +
                    (shift < 1000 ? Math.round(shift) + " m" : (shift / 1000).toFixed(2) + " km")}
              </p>
            )}
            <label>
              检索别名与附近地名
              <input
                maxLength={200}
                value={p.aliases}
                placeholder="多个关键词用空格隔开"
                onChange={(e) => set({ ...p, aliases: e.target.value })}
              />
            </label>
            <label>
              核验依据或纠错原因（仅后台）
              <textarea
                rows={3}
                maxLength={400}
                placeholder="记录实拍 GPS、现场核对日期或纠错理由"
                value={note}
                onChange={(e) => explain(e.target.value)}
              />
            </label>
            {entry.review && (
              <p>
                上次记录 · {new Date(entry.review.updatedAt).toLocaleString("zh-CN")}
                <br />
                {entry.review.note || "未填写说明"}
              </p>
            )}
            {error && <p role="alert">{error}</p>}
            {pending ? (
              <div ref={confirmation} tabIndex={-1} className="vp-note" role="status">
                <strong>{actions[pending]}</strong>
                <p>
                  {pending === "verified"
                    ? point.name +
                      " · " +
                      describe(point) +
                      "。确认已人工核实名称、位置和公开权限。"
                    : pending === "hidden"
                      ? "前台机位库将不再显示该点。此操作不保存表单修改。"
                      : "将撤回人工修改，恢复原始名称和坐标。"}
                </p>
                <div className="vp-actions">
                  <button type="button" className="vp-primary" onClick={() => void save(pending)}>
                    确认{actions[pending]}
                  </button>
                  <button type="button" onClick={() => confirm(undefined)}>
                    取消操作
                  </button>
                </div>
              </div>
            ) : (
              <div className="vp-actions">
                <button type="submit" disabled={!ready}>
                  保存草稿
                </button>
                <button
                  type="button"
                  className="vp-primary"
                  disabled={!ready || !!region?.conflict}
                  onClick={() => void save("verified")}
                >
                  核验并发布
                </button>
                {active && (
                  <button type="button" onClick={() => void save("hidden")}>
                    停用机位
                  </button>
                )}
                {base && entry.review && entry.review.state !== "reset" && (
                  <button type="button" onClick={() => void save("reset")}>
                    恢复原始点位
                  </button>
                )}
              </div>
            )}
          </fieldset>
        </form>
        <section className="ops-card vp-evidence">
          <h2>位置对照</h2>
          {base && (
            <p>
              原始参考 ·{" "}
              <a
                href={"https://www.openstreetmap.org/node/" + entry.id.slice(4)}
                target="_blank"
                rel="noreferrer"
              >
                OSM {entry.id.slice(4)}
              </a>
              <br />
              {base.name}
              <br />
              {describe(base)}
            </p>
          )}
          <p>
            当前公开
            <br />
            {active ? (
              <>
                {active.name}
                <br />
                {describe(active)}
              </>
            ) : (
              "未公开"
            )}
          </p>
          {shift !== null && (
            <p className="vp-note">
              与公开点相距{" "}
              <strong>
                {shift < 1000 ? Math.round(shift) + " m" : (shift / 1000).toFixed(2) + " km"}
              </strong>
            </p>
          )}
          <h3>拟用坐标的地形</h3>
          {position && !preview ? (
            <TerrainCheck key={position.id} point={position} />
          ) : (
            <p>{preview ? "预览模式不请求地形。" : "填写完整坐标后，自动读取本地 DEM。"}</p>
          )}
          <p>名称建议场景 · {scenes[suggested]}。地形仅供对照，不能代替人工核验。</p>
        </section>
      </div>
    </div>
  );
}
