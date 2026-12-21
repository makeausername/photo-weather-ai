"use client";
import { useEffect, useState, useCallback, type FormEvent } from "react";
import {
  mapProviderNames,
  requiresApproval,
  reverseService,
  mapMetricNames,
  mapMetrics,
  type MapReport,
  type MapSettings,
  type MapMetric,
} from "@photo-weather/shared";
import { useAdminRequest, useAdminPreview } from "./admin-data-context";
import "./map-services.css";

const fmt = (value: number) => value.toLocaleString("zh-CN");
const activeMetrics = (s: MapSettings): MapMetric[] =>
  mapMetrics.filter((m) => {
    const reverse = reverseService(s);
    const selected = [s.search, s.fallback];
    return {
      amapMap: s.basemap === "amap",
      tdtTiles: s.basemap === "tianditu",
      openSearch: selected.includes("open_meteo"),
      amapSearch: selected.includes("amap"),
      tdtSearch: s.search === "tianditu",
      browserSearch: s.search === "tdt_browser",
      amapReverse: reverse === "amap",
      tdtReverse: reverse === "tianditu",
      browserReverse: reverse === "tdt_browser",
    }[m];
  });
function Usage({ report }: { report: MapReport }) {
  const [all, setAll] = useState(false);
  const active = activeMetrics(report.config);
  const rows = report.usage.filter((item) => all || active.includes(item.metric) || item.month > 0);
  const warnings = rows.filter((row) => row.alert !== "ok");
  return (
    <section className="ops-card map-ledger">
      <div className="ops-title">
        <h2>接口用量</h2>
        <button type="button" onClick={() => setAll(!all)}>
          {all ? "只看在用与本月记录" : "显示全部"}
        </button>
      </div>
      <p className="map-hint">北京时间 {report.today} · 本月失败计入请求量</p>
      {warnings.length > 0 && (
        <p className="map-warn" role="alert">
          {warnings
            .map(
              (w) =>
                mapMetricNames[w.metric] +
                (w.alert === "over"
                  ? "已达额度"
                  : w.alert === "critical"
                    ? "已用至少 95%"
                    : "接近额度"),
            )
            .join("，")}
        </p>
      )}
      {rows.map((row) => {
        const rule = report.config.quotas[row.metric],
          percent = rule.limit ? (row.used * 100) / rule.limit : 0;
        return (
          <div key={row.metric} className="map-meter" data-state={row.alert}>
            <div>
              <strong>{mapMetricNames[row.metric]}</strong>
              <b>{rule.limit ? Math.floor(percent) + "%" : "未设额度"}</b>
            </div>
            {rule.limit > 0 && (
              <>
                <div className="map-scale">
                  <i style={{ width: Math.min(100, percent) + "%" }} />
                  <em style={{ left: report.config.warning + "%" }} />
                </div>
                <small>
                  {rule.period === "day" ? "日" : "月"}用量 {fmt(row.used)} / {fmt(rule.limit)} ·{" "}
                  {row.used > rule.limit ? "超出" : "剩余"} {fmt(Math.abs(rule.limit - row.used))}
                </small>
              </>
            )}
            <small>
              今日 {fmt(row.today)} · 本月 {fmt(row.month)} · 失败 {fmt(row.failures)}
            </small>
          </div>
        );
      })}
      {!rows.length && <p>当前仅使用坐标查询，本月暂无调用。</p>}
      <p className="map-hint">
        竖线标记 {report.config.warning}% 预警值。用量达到 95%
        另行提醒。底图和浏览器端查询按页面上报估算，服务端按本站请求统计。未包含其他应用与历史账单，计费以服务商控制台为准。
      </p>
    </section>
  );
}

export function MapServicesPanel() {
  const request = useAdminRequest(),
    preview = useAdminPreview();
  const [report, setReport] = useState<MapReport>();
  const [draft, setDraft] = useState<MapSettings>();
  const [keys, setKeys] = useState<{ browserKey?: string | null; serverKey?: string | null }>({});
  const [confirmed, confirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, say] = useState("");
  const reset = useCallback((value: MapReport) => {
    setReport(value);
    setDraft(value.config);
    setKeys({});
    confirm(false);
  }, []);
  const reload = useCallback(
    async (signal?: AbortSignal) => {
      setBusy(true);
      try {
        const next = await request<MapReport>("/admin/map-services", { signal, cache: "no-store" });
        if (signal?.aborted) return;
        if (!next.config || !next.usage) throw Error();
        reset(next);
        say("");
      } catch {
        if (!signal?.aborted) say("地图设置未加载，请检查管理权限和数据库迁移。");
      } finally {
        if (!signal?.aborted) setBusy(false);
      }
    },
    [request, reset],
  );
  useEffect(() => {
    if (preview) return;
    const controller = new AbortController();
    void reload(controller.signal);
    return () => controller.abort();
  }, [reload, preview]);
  if (preview) return <p>预览环境不连接真实地图密钥和用量。</p>;
  if (!draft || !report)
    return (
      <div className="ops-card map-switch" role="status">
        {message || "正在读取地图设置…"}
        {message && (
          <button type="button" onClick={() => void reload()}>
            重新读取
          </button>
        )}
      </div>
    );
  const current = report.config;
  const verify = requiresApproval(current, draft);
  const dirty = current !== draft || Object.keys(keys).length > 0;
  function update(change: Partial<MapSettings>) {
    setDraft({ ...draft!, ...change });
    say("");
    confirm(false);
  }
  function rule(metric: MapMetric, value: Partial<MapSettings["quotas"][MapMetric]>) {
    update({ quotas: { ...draft!.quotas, [metric]: { ...draft!.quotas[metric], ...value } } });
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy || !draft) return;
    setBusy(true);
    say("");
    try {
      const next = await request<MapReport>("/admin/map-services", {
        method: "PATCH",
        body: JSON.stringify({ ...draft, ...keys, authorizationConfirmed: confirmed }),
      });
      reset(next);
      say("设置已保存。重新打开地图或搜索即可使用。");
    } catch (error) {
      say(error instanceof Error ? error.message : "保存失败，请稍后重试。");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="map-switch">
      <div className="map-pair">
        <form className="ops-card" onSubmit={save}>
          <div className="ops-title">
            <h2>地图与地点搜索</h2>
            <button disabled={busy || dirty} type="button" onClick={() => void reload()}>
              刷新用量
            </button>
          </div>
          <p className="map-hint">
            当前底图为{mapProviderNames[current.basemap]}，搜索为{mapProviderNames[current.search]}
            ，反查为{mapProviderNames[reverseService(current)]}。
          </p>
          <fieldset disabled={busy}>
            <div className="map-choices">
              <label>
                地图底图
                <select
                  value={draft.basemap}
                  onChange={(e) => update({ basemap: e.target.value as MapSettings["basemap"] })}
                >
                  <option value="amap">高德地图</option>
                  <option value="tianditu">天地图</option>
                  <option value="off">关闭底图</option>
                </select>
              </label>
              <label>
                地点搜索
                <select
                  value={draft.search}
                  onChange={(e) =>
                    update({
                      search: e.target.value as MapSettings["search"],
                      fallback:
                        e.target.value === draft.fallback || e.target.value === "off"
                          ? "off"
                          : draft.fallback,
                    })
                  }
                >
                  <option value="open_meteo">Open-Meteo</option>
                  <option value="tdt_browser">天地图 · 浏览器端</option>
                  <option value="tianditu">天地图 · 服务器端</option>
                  <option value="amap">高德地图</option>
                  <option value="off">仅用坐标</option>
                </select>
              </label>
              <label>
                选点反查
                <select
                  value={draft.reverse}
                  onChange={(e) => update({ reverse: e.target.value as MapSettings["reverse"] })}
                >
                  <option value="follow">跟随搜索</option>
                  <option value="tdt_browser">天地图 · 浏览器端</option>
                  <option value="tianditu">天地图 · 服务器端</option>
                  <option value="amap">高德地图</option>
                  <option value="off">关闭反查</option>
                </select>
              </label>
              <label>
                备用搜索
                <select
                  value={draft.fallback}
                  disabled={draft.search === "off"}
                  onChange={(e) => update({ fallback: e.target.value as MapSettings["fallback"] })}
                >
                  <option value="off">关闭备用</option>
                  {draft.search !== "open_meteo" && <option value="open_meteo">Open-Meteo</option>}
                  {draft.search !== "amap" && <option value="amap">高德地图</option>}
                </select>
              </label>
            </div>
            <p className="map-hint">
              搜索失败或无匹配时，用户可点选备用服务。Open-Meteo 不支持反查。关闭底图仍可输入坐标。
              {(draft.search === "tdt_browser" || draft.reverse === "tdt_browser") &&
                " 天地图浏览器端需在正式域名启用 JavaScript API、搜索 V2.0 或逆地理编码权限。"}
            </p>
            {(draft.basemap === "amap" ||
              [draft.search, draft.reverse, draft.fallback].includes("amap")) && (
              <div className="map-advice">
                <b>高德授权提醒</b>
                <p>
                  请确认公开运营、打赏及服务器所在地适用的许可。本站不缓存高德搜索与反查响应。
                  <a href="https://lbs.amap.com/pages/terms/" target="_blank" rel="noreferrer">
                    查阅协议 ↗
                  </a>
                </p>
                <p>
                  底图{report.ready.amapMap ? "已配置" : "待配置"} · 搜索
                  {report.ready.amapSearch ? "已配置" : "待配置"}{" "}
                  <a href="#amap-credentials">管理高德密钥</a>
                </p>
              </div>
            )}
            <details
              key={draft.basemap + "-" + draft.search}
              open={
                draft.basemap === "tianditu" ||
                [draft.search, draft.reverse].some((v) => v === "tdt_browser" || v === "tianditu")
              }
            >
              <summary>天地图密钥与署名</summary>
              <p className="map-hint">
                底图与浏览器端查询共用公开的浏览器密钥，请限制正式域名。仅服务器端查询需要另填独立密钥。留空保留原值。
              </p>
              {(["browserKey", "serverKey"] as const).map((k) => (
                <label key={k}>
                  {k === "browserKey" ? "浏览器端 Key" : "服务端 Key"} ·{" "}
                  {keys[k] === null ? "保存后清除" : report.ready[k] ? "已配置" : "未配置"}
                  <span className="map-key">
                    <input
                      type="password"
                      autoComplete="new-password"
                      minLength={16}
                      maxLength={128}
                      placeholder={report.ready[k] ? "已保存，可输入新值" : "填写天地图密钥"}
                      value={keys[k] ?? ""}
                      onChange={(e) => {
                        setKeys({ ...keys, [k]: e.target.value.trim() || undefined });
                        say("");
                      }}
                    />
                    {report.ready[k] && (
                      <button
                        type="button"
                        onClick={() =>
                          setKeys({ ...keys, [k]: keys[k] === null ? undefined : null })
                        }
                      >
                        {keys[k] === null ? "撤销" : "清除"}
                      </button>
                    )}
                  </span>
                </label>
              ))}
              <label>
                当前矢量底图审图号
                <input
                  value={draft.attribution}
                  maxLength={80}
                  placeholder="按天地图当前授权信息填写"
                  onChange={(e) => update({ attribution: e.target.value })}
                />
              </label>
              <p className="map-hint">
                使用国家节点矢量底图及中文注记。请核对授权与署名要求。
                <a href="https://lbs.tianditu.gov.cn/" target="_blank" rel="noreferrer">
                  天地图开发资源 ↗
                </a>
              </p>
            </details>
            <details>
              <summary>额度与预警 · {draft.warning}%</summary>
              <p className="map-hint">
                按控制台填写本站预算。0
                表示不预警。到达阈值时后台提示，服务继续运行。高德默认值参考个人认证配额，其他应用可能共用额度。
              </p>
              <label>
                预警百分比
                <input
                  type="number"
                  min={1}
                  max={100}
                  required
                  value={draft.warning || ""}
                  onChange={(e) => update({ warning: Number(e.target.value) })}
                />
              </label>
              {mapMetrics.map((m) => (
                <div className="map-budget" key={m}>
                  <span>{mapMetricNames[m]}</span>
                  <select
                    aria-label={mapMetricNames[m] + "周期"}
                    value={draft.quotas[m].period}
                    onChange={(e) => rule(m, { period: e.target.value as "day" | "month" })}
                  >
                    <option value="month">每月</option>
                    <option value="day">每日</option>
                  </select>
                  <input
                    type="number"
                    aria-label={mapMetricNames[m] + "额度"}
                    min={0}
                    max={2000000000}
                    placeholder="0"
                    value={draft.quotas[m].limit || ""}
                    onChange={(e) => rule(m, { limit: Number(e.target.value) })}
                  />
                </div>
              ))}
            </details>
            {verify && (
              <label className="map-approval">
                <input
                  type="checkbox"
                  checked={confirmed}
                  onChange={(e) => confirm(e.target.checked)}
                />
                已核实所选服务的使用授权与地图展示要求
              </label>
            )}
            <div className="map-save">
              <button type="submit" disabled={!dirty || (verify && !confirmed)}>
                {busy ? "正在提交…" : "保存地图设置"}
              </button>
              {dirty && (
                <button
                  type="button"
                  onClick={() => {
                    reset(report);
                    say("");
                  }}
                >
                  撤销修改
                </button>
              )}
            </div>
            {message && <p role="status">{message}</p>}
          </fieldset>
        </form>
        <Usage report={report} />
      </div>
      <div id="amap-credentials" />
    </div>
  );
}
