import {
  classifyGlowWindowLifecycle,
  type ForecastHorizon,
  type ForecastCalculationResult,
} from "@photo-weather/shared";
import {
  averageField,
  glowScore,
  formatWeatherNumber as n,
  localWindow,
} from "./free-weather-data";

export type Phase = "sunrise" | "sunset";
export type ViewChoice = {
  date?: string;
  phase?: Phase;
  horizon?: ForecastHorizon;
  automatic?: boolean;
};
// Only carry an explicit date. Automatic suggestions depend on the new station.
export function choiceForStation(previous: ViewChoice): ViewChoice {
  return previous.date && previous.automatic === false ? previous : { automatic: true };
}
export function readViewChoice(params: URLSearchParams): ViewChoice {
  const date = params.get("pwDay") ?? "",
    p = params.get("pwPhase"),
    h = params.get("pwRange");
  return {
    ...(params.get("pwAuto") === "1" ? { automatic: true } : {}),
    date: /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : undefined,
    phase: p === "sunrise" || p === "sunset" ? p : undefined,
    horizon: h === "24h" || h === "48h" || h === "72h" || h === "7d" ? h : undefined,
  };
}

export function restoreChoice(params: URLSearchParams, saved: URLSearchParams) {
  const explicit = readViewChoice(params);
  const previous = readViewChoice(saved);
  const selection = explicit.date || explicit.phase ? explicit : previous;
  return {
    ...selection,
    horizon: explicit.horizon ?? previous.horizon,
    automatic: selection.automatic ?? !(selection.date || selection.phase),
  };
}

export function glowConditions(
  result: ForecastCalculationResult,
  date: string,
  phase: Phase,
  now: number,
) {
  const item = result.glowAnalysis.canonicalWindows.find(
    (w) => w.date === date && w.phase === phase,
  );
  const astro = result.astroSummaries.find((a) => a.date === date);
  const dawn = phase === "sunrise";
  const event = item?.eventAt ?? astro?.[phase];
  const angle = dawn ? astro?.sunriseAzimuth : astro?.sunsetAzimuth;
  const azimuth =
    typeof angle === "number" && Number.isFinite(angle)
      ? ((Math.round(angle) % 360) + 360) % 360
      : undefined;
  const direction =
    azimuth == null
      ? "方位待确认"
      : [
          "北",
          "东北偏北",
          "东北",
          "东北偏东",
          "东",
          "东南偏东",
          "东南",
          "东南偏南",
          "南",
          "西南偏南",
          "西南",
          "西南偏西",
          "西",
          "西北偏西",
          "西北",
          "西北偏北",
        ][Math.round(azimuth / 22.5) % 16] +
        " " +
        azimuth +
        "°";
  const hours = (result.professionalHourlyData ?? []).filter(
    (row) => event && Math.abs(Date.parse(row.time) - Date.parse(event)) < 90 * 60000,
  );
  const low = averageField(hours, "cloudLowPercent"),
    mid = averageField(hours, "cloudMidPercent"),
    high = averageField(hours, "cloudHighPercent"),
    wind = averageField(hours, "windSpeedMs"),
    vis = averageField(hours, "visibilityMeters");
  const score = glowScore(result, date, phase);
  const state = classifyGlowWindowLifecycle({
    startAt: item?.bestStartAt,
    endAt: item?.bestEndAt,
    evaluatedAt: now,
    rangeStartAt: result.forecastStart,
    rangeEndAt: result.forecastEnd,
    timezone: result.calendarBasis.timezone,
  }).state;
  const ended =
    state === "ended" ||
    (!item?.bestEndAt && !!event && Date.parse(item?.candidateEndAt ?? event) < now);
  const available = score != null && (state === "active" || state === "upcoming");
  const verdict = ended
    ? "时段已过"
    : state === "outside_horizon"
      ? "超出预报范围"
      : !available
        ? "资料不足"
        : item?.recommendationLabel ?? "查看时段条件";
  const span =
    score == null || state === "outside_horizon"
      ? "暂无可用窗口"
      : localWindow(item?.bestStartAt, item?.bestEndAt, result.calendarBasis.timezone);
  const confidence =
    score == null || item?.confidence == null
      ? "待确认"
      : item.confidence >= 75
        ? "较高"
        : item.confidence >= 50
          ? "中等"
          : "偏低";
  const breakdown = item?.scoreBreakdown;
  const reason = ended
    ? "本次观测时段已结束，请选择其他日期或时段。"
    : !available
      ? "当前范围没有完整的时段预报，可扩大范围或切换朝晚霞。"
      : breakdown && breakdown.precipitationDisruptionRisk >= 60
        ? "降水可能干扰拍摄，出发前请复核逐小时降水。"
        : low != null && low >= 50
          ? "低云较多，注意地平线附近的遮挡。"
          : vis != null && vis < 5000
            ? "能见度偏低，远景层次可能不清晰。"
            : low == null || high == null
              ? "分层云量不完整，出发前请确认现场云况。"
              : "低云 " +
                n(low, "%") +
                "，高云 " +
                n(high, "%") +
                "。" +
                (high < 15 && mid != null && mid < 15
                  ? "中高云偏少，留意局部云带。"
                  : "请留意地平线附近的云隙。");
  return {
    date,
    phase,
    event,
    azimuth,
    direction,
    low: n(low, "%"),
    mid: n(mid, "%"),
    high: n(high, "%"),
    wind: n(wind, "", 1),
    visibility: n(vis == null ? null : vis / 1000, "", 1),
    score,
    span,
    availability: available,
    ended,
    verdict,
    reason,
    confidence,
    agreement: item?.providerAgreement?.summaryZh,
    cloud: averageField(hours, "cloudTotalPercent"),
  };
}

export function selectWindow(
  result: ForecastCalculationResult,
  now: number,
  preferred: ViewChoice = {},
) {
  if (preferred.automatic) preferred = {};
  const dates = result.targetDates;
  const day = preferred.date && dates.includes(preferred.date) ? preferred.date : undefined;
  const candidates = result.glowAnalysis.canonicalWindows
    .filter(
      (w) =>
        (day ? w.date === day : dates.includes(w.date)) &&
        glowScore(result, w.date, w.phase) != null,
    )
    .filter(
      (w) =>
        classifyGlowWindowLifecycle({
          startAt: w.bestStartAt,
          endAt: w.bestEndAt,
          evaluatedAt: now,
          rangeStartAt: result.forecastStart,
          rangeEndAt: result.forecastEnd,
        }).isRecommendationEligible,
    )
    .sort((a, b) => Date.parse(a.bestStartAt!) - Date.parse(b.bestStartAt!));
  const selected = candidates.find((w) => w.phase === preferred.phase) ?? candidates[0];
  return {
    date: day ?? selected?.date ?? dates[0] ?? "",
    phase:
      day && preferred.phase ? preferred.phase : selected?.phase ?? preferred.phase ?? "sunset",
  };
}
