"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import type { AdminOperations } from "@photo-weather/shared";
import { useAdminHref, useAdminPreview, useAdminRequest } from "./admin-data-context";
import { AdminIcon } from "./admin-icon";
import { shanghai, lastDay, hour } from "./admin-operations";

export function useOperations() {
  const request = useAdminRequest(),
    preview = useAdminPreview();
  const [data, set] = useState<AdminOperations>(),
    [failed, fail] = useState(false),
    [busy, loading] = useState(!preview),
    [tick, reload] = useState(0);
  useEffect(() => {
    if (preview) return;
    const controller = new AbortController();
    loading(true);
    let timer: ReturnType<typeof setTimeout>;
    function refresh() {
      if (!document.hidden) reload((v) => v + 1);
    }
    void request<AdminOperations>("/admin/operations", {
      signal: controller.signal,
      cache: "no-store",
    })
      .then((res) => {
        if (!controller.signal.aborted) {
          set(res);
          fail(false);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) fail(true);
      })
      .finally(() => {
        if (controller.signal.aborted) return;
        loading(false);
        timer = setTimeout(refresh, 60000);
        document.addEventListener("visibilitychange", refresh);
      });
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [request, preview, tick]);
  return { data, failed, busy, reload: () => reload((v) => v + 1), preview };
}

export function SampleStatus({ source }: { source: ReturnType<typeof useOperations> }) {
  const { preview, data, failed, busy, reload } = source;
  return (
    <div className="ops-caption">
      <span role="status">
        {preview
          ? "本地预览不读取运行数据"
          : failed
            ? data
              ? "更新失败，保留上次采样"
              : "未能获取监控数据，请检查权限或连接"
            : data
              ? "本实例自 " +
                shanghai(data.startedAt, {
                  month: "numeric",
                  day: "numeric",
                  hour: "2-digit",
                  minute: "2-digit",
                }) +
                " 起统计，重启后清零。更新于 " +
                shanghai(data.sampledAt)
              : "正在读取运行数据…"}
      </span>
      {!preview && (
        <button type="button" onClick={reload} disabled={busy}>
          <AdminIcon name="refresh" />
          {busy ? "读取中…" : "刷新"}
        </button>
      )}
    </div>
  );
}
function storage(value: { total: number; used: number } | null | undefined) {
  const gb = (n: number) => (n / 2 ** 30).toLocaleString("zh-CN", { maximumFractionDigits: 1 });
  return value
    ? {
        text: gb(value.used) + " / " + gb(value.total) + " GB",
        value: Math.round((value.used / value.total) * 100),
      }
    : null;
}
export function Resources({
  data,
  showLink = true,
}: {
  data?: AdminOperations;
  showLink?: boolean;
}) {
  const r = data?.resources;
  const href = useAdminHref();
  return (
    <section className="ops-card ops-resources">
      <div className="ops-title">
        <h2>系统资源</h2>
        {showLink && (
          <Link href={href("/admin/monitor")}>
            服务监控 <AdminIcon name="chevron" />
          </Link>
        )}
      </div>
      {(
        [
          [
            "处理器",
            r?.cpuPercent == null ? null : { text: r.cpuPercent + "%", value: r.cpuPercent },
          ],
          ["内存", storage(r?.memory)],
          ["应用所在磁盘", storage(r?.disk)],
        ] as const
      ).map(([label, item]) => (
        <div key={label} className="ops-resource">
          <div>
            <strong>{label}</strong>
            <span>{item?.text ?? "暂无采样"}</span>
          </div>
          {item && <meter aria-label={label} min={0} max={100} value={item.value} />}
        </div>
      ))}
      <p className="ops-meta">主机资源，处理器显示采样间隔内的平均占用。</p>
    </section>
  );
}
export function AdminMonitor() {
  const source = useOperations(),
    { data } = source;
  const [onlyIssues, filter] = useState(false);
  const list = data ? lastDay(data) : [];
  const issues = list.filter((row) => row.attention);
  const fc = list.find((row) => row.key === "forecast");
  const href = useAdminHref();
  return (
    <div className="ops-stack ops-blue">
      <section className="ops-card">
        <div className="ops-stats">
          {[
            ["预报请求", fc?.requests],
            ["成功率", fc?.success],
            ["平均响应", fc?.average],
            ["有效缓存命中率", fc?.cache],
          ].map(([label, value]) => (
            <div key={label}>
              <span>{label}</span>
              <b>{value ?? "—"}</b>
            </div>
          ))}
        </div>
        <SampleStatus source={source} />
      </section>
      <section className="ops-card">
        <div className="ops-title">
          <h2>接口记录</h2>
          <div className="ops-tabs">
            {[false, true].map((active) => (
              <button
                key={String(active)}
                aria-pressed={active === onlyIssues}
                onClick={() => filter(active)}
              >
                {active ? "需关注 " + issues.length : "全部"}
              </button>
            ))}
          </div>
        </div>
        <p className="ops-meta">
          最近 24 个整点时段（含本小时）。仅统计已结束的请求，排除 202
          轮询。耗时包含服务端处理和等待上游的时间。
        </p>
        <div className="ops-log ops-columns">
          <span>接口</span>
          <span>请求数</span>
          <span>成功率</span>
          <span>最近响应</span>
          <span>每小时状态</span>
        </div>
        {(onlyIssues ? issues : list).map((row) => (
          <details className="ops-log-row" key={row.key}>
            <summary className="ops-log">
              <b>{row.label}</b>
              <span>{row.requests} 次</span>
              <span>{row.success}</span>
              <span>{row.last ? row.last.lastMs + " ms" : "—"}</span>
              <span className="ops-slots">
                {Array.from({ length: 24 }, (_, i) => {
                  const time = row.start + i * hour;
                  const slot = row.rows.find((r) => r.hour === time);
                  return (
                    <i
                      key={i}
                      data-state={slot?.failures || slot?.stale ? "issue" : slot ? "ok" : "none"}
                      title={
                        shanghai(time) +
                        " · " +
                        (slot
                          ? slot.requests +
                            " 次，失败 " +
                            slot.failures +
                            " 次，旧缓存 " +
                            slot.stale +
                            " 次"
                          : "无样本")
                      }
                    />
                  );
                })}
              </span>
            </summary>
            <p>
              {row.last
                ? "最近一次 " +
                  shanghai(row.last.lastAt) +
                  " · HTTP " +
                  row.last.lastStatus +
                  " · 平均耗时 " +
                  row.average +
                  " · 失败 " +
                  row.failures +
                  " 次 · 旧缓存回退 " +
                  row.stale +
                  " 次"
                : "该时段没有请求样本。"}
            </p>
            {row.rows.length > 0 && (
              <div className="ops-hours">
                {row.rows
                  .slice()
                  .reverse()
                  .map((r) => (
                    <span key={r.hour}>
                      {shanghai(r.hour)} · {r.requests} 次 · 失败 {r.failures} · 回退 {r.stale}
                    </span>
                  ))}
              </div>
            )}
          </details>
        ))}
        {onlyIssues && !issues.length && data && (
          <p role="status" className="aw-empty">
            已采样时段没有失败或旧缓存回退记录。
          </p>
        )}
        <div className="ops-legend">
          <i data-state="ok" />
          成功 <i data-state="issue" />
          失败或回退 <i data-state="none" />
          无样本
        </div>
        <p className="ops-meta">
          展开接口查看小时明细。有效缓存命中率仅计算预报成功响应中的新鲜缓存，未计入旧缓存回退。
        </p>
      </section>
      <div className="ops-split">
        <Resources data={data} showLink={false} />
        <section className="ops-card">
          <h2>排查入口</h2>
          {[
            ["/admin/terrain", "机位诊断"],
            ["/admin/providers/weather", "测试天气服务"],
            ["/admin/providers/geo", "检查地图配置"],
            ["/admin/audit", "操作日志"],
          ].map(([path, title]) => (
            <Link key={path} className="ops-row" href={href(path!)}>
              {title}
              <AdminIcon name="chevron" />
            </Link>
          ))}
        </section>
      </div>
    </div>
  );
}
