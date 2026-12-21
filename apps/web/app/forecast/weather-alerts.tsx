import React from "react";
import {
  regionLabel,
  scopeLabels,
  formatLocalDateTime,
  type ForecastCalculationResult,
} from "@photo-weather/shared";
import { Badge, Card } from "../../components/ui";

const colorLabels = {
  blue: "蓝色",
  yellow: "黄色",
  orange: "橙色",
  red: "红色",
  unknown: "等级未明确",
};

export function WeatherAlerts({
  result,
  asOf,
}: {
  readonly result: ForecastCalculationResult;
  readonly asOf?: number;
}) {
  const alerts = (result.weatherAlerts ?? []).filter(
    (alert) => !asOf || !alert.endsAt || Date.parse(alert.endsAt) > asOf,
  );
  const region = result.pointRegion;
  const info = region && (
    <div className="text-xs leading-5">
      机位归属参考 · {regionLabel(region)} ·{" "}
      <a
        href="https://www.openstreetmap.org/copyright"
        target="_blank"
        rel="noreferrer"
        className="underline"
      >
        © OpenStreetMap 贡献者
      </a>{" "}
      · {region.version}
    </div>
  );
  if (alerts.length === 0) {
    if (result.weatherAlertsStatus === "available") return info ?? null;
    return (
      <Card className="p-4 text-sm text-muted-foreground" data-weather-alert-status="unavailable">
        {info}天气预警暂未获取，请在出发前查看当地气象部门的最新预警。
      </Card>
    );
  }
  const attributions = [...new Set(alerts.flatMap((alert) => alert.attributions ?? []))];
  return (
    <div className="grid min-w-0 gap-2" data-weather-alert-status="available">
      {info}
      {result.weatherDataFreshness === "stale" && <p>预警来自过期缓存，请核对当地最新发布。</p>}
      <details className="rounded-xl border border-amber-400 bg-amber-50 p-3 text-sm leading-6 text-amber-950 [overflow-wrap:anywhere]">
        <summary className="min-h-11 cursor-pointer font-semibold">
          天气预警 · 共 {alerts.length} 条 · 查看详情
          <span className="block">
            {scopeLabels[alerts[0]?.scope ?? "unknown"]} · {alerts[0]?.title}
          </span>
          <span className="block text-xs font-normal leading-5">
            {Object.entries(scopeLabels)
              .flatMap(([scope, label]) => {
                const count = alerts.filter((a) => (a.scope ?? "unknown") === scope).length;
                return count ? [label + " " + count] : [];
              })
              .join(" / ")}
          </span>
        </summary>
        <div className="my-2 text-xs leading-5">
          预警查询坐标保留两位小数。按发布单位标注，实际影响范围以预警原文为准。出发前请复核当地最新预警。
        </div>
        {alerts.map((alert) => (
          <article
            key={alert.id}
            className="grid min-w-0 gap-2 break-words border-t border-amber-300 py-3"
          >
            <div className="flex flex-wrap items-center gap-2">
              <span>{scopeLabels[alert.scope ?? "unknown"]}</span>
              <Badge variant="warning">{colorLabels[alert.level]}</Badge>
              <h3 className="font-semibold">{alert.title}</h3>
            </div>
            <p className="text-sm leading-6">{alert.description}</p>
            {alert.instruction ? <p className="text-sm leading-6">{alert.instruction}</p> : null}
            {alert.senderName ? (
              <p className="text-xs text-muted-foreground">发布部门：{alert.senderName}</p>
            ) : null}
            <p className="text-xs text-muted-foreground">
              {alert.issuedAt && (
                <>
                  发布：{formatLocalDateTime(alert.issuedAt, result.calendarBasis.timezone)}
                  <br />
                </>
              )}
              {alert.onsetAt && alert.onsetAt !== alert.startsAt && (
                <>
                  预计开始：{formatLocalDateTime(alert.onsetAt, result.calendarBasis.timezone)}
                  <br />
                </>
              )}
              生效：{formatLocalDateTime(alert.startsAt, result.calendarBasis.timezone)}
              {alert.endsAt
                ? `；到期：${formatLocalDateTime(alert.endsAt, result.calendarBasis.timezone)}`
                : ""}
            </p>
          </article>
        ))}
        {attributions.length > 0 ? (
          <div className="grid gap-1 break-words text-xs text-muted-foreground">
            {attributions.map((text) => (
              <p key={text}>{text}</p>
            ))}
          </div>
        ) : null}
      </details>
    </div>
  );
}
