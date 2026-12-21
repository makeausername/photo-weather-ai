"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { mapProviderNames, type MapReport, type AdminOperations } from "@photo-weather/shared";
import type { AdminAuditLog, SafeProviderConfig } from "../admin-api";
import { useAdminHref, useAdminRequest } from "./admin-data-context";
import { AdminIcon, type AdminIconName } from "./admin-icon";
import { lastDay, periods, shanghai } from "./admin-operations";
import { Resources, SampleStatus, useOperations } from "./admin-monitor";

function Traffic({ data }: { data?: AdminOperations }) {
  const [days, set] = useState(false);
  const points = data ? periods(data, days) : [];
  const total = points.reduce((n, p) => n + (p.value ?? 0), 0);
  const max = Math.max(4, Math.ceil(Math.max(0, ...points.map((p) => p.value ?? 0)) / 4) * 4);
  const line = points.flatMap(({ value }, i) =>
    value === null ? [] : [{ x: (i * 500) / (points.length - 1), y: 130 - (130 * value) / max }],
  );
  const path = line.map(({ x, y }, i) => (i ? "L" : "M") + x + " " + y).join(" ");
  return (
    <section className="ops-card">
      <div className="ops-title">
        <h2>预报查询量</h2>
        <div className="ops-tabs">
          {[false, true].map((d) => (
            <button key={String(d)} aria-pressed={days === d} onClick={() => set(d)}>
              {d ? "7 天" : "24 小时"}
            </button>
          ))}
        </div>
      </div>
      {data && total > 0 ? (
        <div className="ops-graph">
          {line.length === 1 && (
            <p className="ops-first-sample">
              刚开始统计
              <br />
              下个{days ? "自然日" : "整点"}可对比趋势
            </p>
          )}
          <svg
            viewBox="0 0 500 130"
            preserveAspectRatio="none"
            role="img"
            aria-label={"该时段已记录 " + total + " 次预报请求"}
          >
            <defs>
              <linearGradient id="ops-fill" x1="0" y1="0" x2="0" y2="1">
                <stop stopColor="currentColor" stopOpacity=".25" />
                <stop offset="1" stopColor="currentColor" stopOpacity=".02" />
              </linearGradient>
            </defs>
            {[0, 1, 2, 3, 4].map((k) => (
              <path
                key={k}
                d={"M0 " + 32.5 * k + "h500"}
                stroke="var(--border)"
                strokeDasharray="4 4"
              />
            ))}
            <path fill="url(#ops-fill)" d={path + "V130H" + line[0]!.x + "Z"} />
            <path
              fill="none"
              stroke="currentColor"
              vectorEffect="non-scaling-stroke"
              strokeWidth="2"
              d={path}
            />
          </svg>
          <div className="ops-y">
            {[4, 3, 2, 1, 0].map((k) => (
              <span key={k}>
                {((max * k) / 4).toLocaleString("zh-CN", { notation: "compact" })}
              </span>
            ))}
          </div>
          <div className="ops-x">
            {points.map(({ start, value, label }, i) => (
              <span
                key={start}
                title={label + "　" + (value ?? "未采集")}
                style={{ left: (100 * i) / (points.length - 1) + "%" }}
              >
                {value !== null && <i style={{ bottom: (100 * value) / max + "%" }} />}
                {(days ? i % 2 === 0 : [0, 6, 12, 18, 23].includes(i)) && <small>{label}</small>}
              </span>
            ))}
          </div>
        </div>
      ) : (
        <p className="ops-blank">{data ? "尚无已完成的预报请求" : "暂无查询量数据"}</p>
      )}
      <p className="ops-meta">
        {data
          ? "采样期共 " + total.toLocaleString("zh-CN") + " 次，空白时段未采集。"
          : "等待本实例的运行记录。"}
      </p>
    </section>
  );
}
type Config = {
  connected: boolean;
  providers?: SafeProviderConfig[];
  logs?: AdminAuditLog[];
  observations?: number;
  maps?: MapReport;
};
export function AdminDashboardClient() {
  const href = useAdminHref(),
    request = useAdminRequest();
  const source = useOperations(),
    { data, preview } = source;
  const [config, save] = useState<Config>();
  useEffect(() => {
    const controller = new AbortController(),
      options = { signal: controller.signal };
    void Promise.allSettled([
      request("/admin/settings", options),
      request<{ providers: SafeProviderConfig[] }>("/admin/providers", options),
      request<{ logs: AdminAuditLog[] }>("/admin/audit-logs?limit=5", options),
      request<{ overview: { totalObservedOutcomes: number } }>(
        "/admin/calibration/overview",
        options,
      ),
      request<MapReport>("/admin/map-services", options),
    ]).then(([settings, providers, audit, calibration, maps]) => {
      if (!controller.signal.aborted)
        save({
          maps: maps.status === "fulfilled" && maps.value?.config ? maps.value : undefined,
          connected: settings.status === "fulfilled",
          providers: providers.status === "fulfilled" ? providers.value.providers : undefined,
          logs: audit.status === "fulfilled" ? audit.value.logs : undefined,
          observations:
            calibration.status === "fulfilled"
              ? calibration.value.overview.totalObservedOutcomes
              : undefined,
        });
    });
    return () => controller.abort();
  }, [request]);
  const day = data ? lastDay(data) : [];
  const maps = config?.maps;
  const alerts = maps?.usage.filter((item) => item.alert !== "ok").length ?? 0;
  const mapInfo = maps
    ? `底图 ${mapProviderNames[maps.config.basemap]} · 搜索 ${mapProviderNames[maps.config.search]}`
    : "查看底图与地点搜索";
  const weather = config?.providers?.filter(
    (p) => p.providerType === "weather" && ["qweather", "open_meteo"].includes(p.providerCode),
  );
  const attention = day.filter((s) => s.attention);
  const now = data?.sampledAt;
  const localHour = now ? (new Date(now).getUTCHours() + 8) % 24 : null;
  const greeting =
    localHour === null
      ? "你好"
      : localHour < 6
        ? "夜深了"
        : localHour < 12
          ? "上午好"
          : localHour < 18
            ? "下午好"
            : "晚上好";
  const metrics: [string, string | number, string, AdminIconName, string][] = [
    [
      "今日查询",
      data ? periods(data, true).at(-1)?.value ?? 0 : "—",
      "北京时间 · 已完成",
      "chart",
      "/admin/monitor",
    ],
    [
      "预报成功率",
      day.find((s) => s.key === "forecast")?.success ?? "—",
      "近 24 个小时段",
      "monitor",
      "/admin/monitor",
    ],
    [
      "地形剖面",
      !data ? "—" : data.publicElevation ? "已开启" : "未开启",
      "在线高程采样",
      "mountain",
      "/admin/terrain",
    ],
    ["观测标注", config?.observations ?? "—", "校准记录总数", "log", "/admin/calibration"],
  ];
  const issues =
    config &&
    (!config.connected || !config.providers || !config.logs || config.observations == null);
  return (
    <div className="ops-stack">
      <section className="ops-hero">
        <span>
          {now ? shanghai(now, { month: "long", day: "numeric", weekday: "long" }) : "逐光天气"}
        </span>
        <h2>{greeting}，管理员</h2>
        <p>
          {preview
            ? "本地只读预览"
            : !data
              ? source.failed
                ? "运行数据暂时不可用"
                : "正在读取运行数据…"
              : attention.length
                ? attention.length + " 个接口有失败或回退记录"
                : day.some((r) => r.requests)
                  ? "已采样的接口暂无异常记录"
                  : "等待首个接口请求"}
        </p>
        <Link href={href(attention.length ? "/admin/monitor" : "/admin/terrain")}>
          {attention.length ? "查看提醒" : "机位诊断"}
          <AdminIcon name="next" />
        </Link>
      </section>
      {issues && (
        <div role="status" className="aw-preview-notice">
          部分数据读取失败，请检查服务连接与管理员权限。
        </div>
      )}
      <section className="ops-card ops-stats">
        {metrics.map(([label, value, note, icon, path]) => (
          <Link key={label} href={href(path)}>
            <span>
              <AdminIcon name={icon} />
              {label}
            </span>
            <b>{value.toLocaleString("zh-CN")}</b>
            <small>{note}</small>
          </Link>
        ))}
      </section>
      <div className="ops-split">
        <Traffic data={data} />
        <Resources data={data} />
      </div>
      <div className="ops-split ops-lower">
        <section className="ops-card">
          <div className="ops-title">
            <h2>天气数据源与地图</h2>
            <Link href={href("/admin/monitor")}>
              接口记录 <AdminIcon name="chevron" />
            </Link>
          </div>
          {(
            [
              ["qweather", "和风天气", "实况与预警", "cloud"],
              ["open_meteo", "Open-Meteo", "多模型天气与海拔数据", "monitor"],
              ["maps", "地图服务", mapInfo, "map"],
            ] as const
          ).map(([code, label, note, icon]) => {
            const p = config?.providers?.find((p) => p.providerCode === code);
            return (
              <Link
                key={code}
                className="ops-row"
                href={href("/admin/providers/" + (code === "maps" ? "geo" : "weather"))}
              >
                <i>
                  <AdminIcon name={icon} />
                </i>
                <span>
                  <strong>{label}</strong>
                  <small>{note}</small>
                </span>
                {code === "maps" ? (
                  <em data-on={!!maps && !alerts}>
                    {alerts ? alerts + " 项预警" : maps ? "查看用量" : "未读取"}
                  </em>
                ) : (
                  <em data-on={p?.enabled}>
                    {!config?.providers
                      ? "未读取"
                      : !p
                        ? "未配置"
                        : p.enabled
                          ? "已启用"
                          : "未启用"}
                  </em>
                )}
                <AdminIcon name="chevron" />
              </Link>
            );
          })}
          <p className="ops-meta">
            {weather &&
              "天气数据源已启用 " +
                weather.filter((p) => p.enabled).length +
                " / " +
                weather.length +
                "。"}
            进入配置页可测试连接。
          </p>
        </section>
        <section className="ops-card">
          <div className="ops-title">
            <h2>最近操作</h2>
            <Link href={href("/admin/audit")}>
              全部日志 <AdminIcon name="chevron" />
            </Link>
          </div>
          {config?.logs?.length ? (
            config.logs.map((log) => (
              <Link key={log.id} href={href("/admin/audit")} className="ops-row">
                <span>
                  <strong>{log.actionLabel}</strong>
                  <small>
                    {log.targetLabel} {log.targetSummary} · {log.actorLabel}
                  </small>
                </span>
                <small>
                  {shanghai(Date.parse(log.createdAt), {
                    month: "numeric",
                    day: "numeric",
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </small>
              </Link>
            ))
          ) : (
            <p className="aw-empty">
              {!config
                ? "正在读取操作记录…"
                : config.logs
                  ? "暂无操作记录，保存配置后会显示在这里。"
                  : "日志读取失败"}
            </p>
          )}
          <Link className="ops-row" href={href("/admin/settings")}>
            网站设置{" "}
            <em data-on={config?.connected}>
              {!config ? "读取中…" : config.connected ? "已连接" : "读取失败"}
            </em>
            <AdminIcon name="chevron" />
          </Link>
          <Link className="ops-row" href="/">
            检查前台效果
            <AdminIcon name="next" />
          </Link>
        </section>
      </div>
      <SampleStatus source={source} />
    </div>
  );
}
