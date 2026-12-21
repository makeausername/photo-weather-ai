"use client";
import { useEffect, useState } from "react";
import type { VerificationReport, VerificationRow } from "@photo-weather/shared";
import { useAdminPreview, useAdminRequest } from "./admin-data-context";

const labels = {
  lead: "预报提前量",
  province: "省级分区",
  height: "机位海拔",
  model: "可用数据源组合",
  season: "季节",
  source: "采样方式",
};
const show = (value: number | null, unit: string) =>
  value === null ? "—" : value.toFixed(1) + " " + unit;
function Metrics({ row: r }: { row: VerificationRow }) {
  const wet = r.hits + r.misses;
  return (
    <article className="min-w-0 rounded-xl border p-3 text-sm leading-6 [overflow-wrap:anywhere]">
      <h3 className="font-semibold">{r.groupName}</h3>
      <p>
        已配对 {r.matched} · 待核对 {r.pending} · 未配对 {r.total - r.matched - r.pending}
      </p>
      {r.matched > 0 && (
        <>
          {r.matched < 30 && <p className="text-amber-700">样本不足 30，暂不用于评价</p>}
          <dl className="my-2 grid grid-cols-2 gap-2">
            <div>
              <dt>气温平均误差</dt>
              <dd>{show(r.temp, "°C")}</dd>
            </div>
            <div>
              <dt>风速平均误差</dt>
              <dd>{show(r.wind, "m/s")}</dd>
            </div>
            <div>
              <dt>云量平均误差</dt>
              <dd>{show(r.cloud, "百分点")}</dd>
            </div>
            <div>
              <dt>降水信号命中率</dt>
              <dd>{wet ? show((100 * r.hits) / wet, "%") : "无降水正样本"}</dd>
            </div>
          </dl>
          <p>
            命中 {r.hits} · 漏报 {r.misses} · 空报 {r.falseAlarms} · 正确无降水 {r.dry}
          </p>
          {r.latest && (
            <p>
              最近实况 {new Date(r.latest).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })}{" "}
              北京时间
            </p>
          )}
        </>
      )}
    </article>
  );
}
export function VerificationPanel() {
  const request = useAdminRequest(),
    preview = useAdminPreview();
  const [by, setBy] = useState("lead"),
    [refresh, reload] = useState(0);
  const [report, set] = useState<VerificationReport | null>();
  useEffect(() => {
    if (preview) return;
    const controller = new AbortController();
    const signal = controller.signal;
    void request<VerificationReport>("/admin/forecast-checks?by=" + by, {
      cache: "no-store",
      signal,
    })
      .then((r) => {
        if (!signal.aborted) set(Array.isArray(r.rows) ? r : null);
      })
      .catch(() => {
        if (!signal.aborted) set(null);
      });
    return () => controller.abort();
  }, [request, by, refresh, preview]);
  if (preview) return null;
  return (
    <details className="mb-4 min-w-0 rounded-2xl border p-4">
      <summary className="min-h-11 cursor-pointer font-semibold">
        预报验证 · 近 90 天
        {report ? " · 已配对 " + report.rows.reduce((n, r) => n + r.matched, 0) + " 条" : ""}
      </summary>
      <div className="flex flex-wrap items-center gap-3">
        <select
          className="min-h-11 max-w-full rounded-lg border bg-transparent px-3 text-base"
          aria-label="验证分组"
          value={by}
          onChange={(e) => {
            set(undefined);
            setBy(e.target.value);
          }}
        >
          {Object.entries(labels).map(([v, label]) => (
            <option key={v} value={v}>
              {label}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="min-h-11 rounded-lg border px-4"
          onClick={() => {
            set(undefined);
            reload((n) => n + 1);
          }}
        >
          刷新统计
        </button>
      </div>
      <div aria-live="polite" className="my-3 grid min-w-0 gap-3 lg:grid-cols-2">
        {report === undefined
          ? "正在读取…"
          : !report
            ? "暂时无法读取，请检查权限或数据库迁移。"
            : report.rows.length
              ? report.rows.map((r) => <Metrics key={r.groupName} row={r} />)
              : "等待真实预报与后续实况，暂无验证结果。"}
      </div>
      <p className="text-sm leading-6">
        日常查询自动留样
        {report?.stations
          ? "，另有 " + report.stations + " 个固定样点每 6 小时采集一次"
          : "，未启用额外定时查询"}
        。按相同坐标、整点前后 10 分钟核对和风城市实况，显示平均绝对误差。降水按同一时标 ≥ 0.1 mm
        判断，命中率为命中数除以实况有降水的样本数。
      </p>
      <p className="text-sm leading-6">
        实况仅供区域参考，山区可能有海拔差。样本受查询频率影响，未配对不计入误差。阵风、云海和霞光缺少可靠实测标签，暂不评级。
      </p>
    </details>
  );
}
