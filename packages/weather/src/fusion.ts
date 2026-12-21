import { applyWind, chooseWind } from "./wind.js";
import type {
  CloudLayerCoverageSummary,
  CloudLayerFieldCoverageSummary,
  AerosolTransparencyImpact,
  Coordinates,
  ForecastTarget,
  NormalizedCurrentWeather,
  NormalizedDailyWeather,
  NormalizedHourlyWeather,
  NormalizedWeatherFieldMetadataMap,
  TerrainProfileSummary,
  WeatherAerosolDiagnostics,
  WeatherConfidenceLevel,
  WeatherFusionSummary,
  WeatherMultiModelConsensusDiagnostics,
} from "@photo-weather/shared";
import {
  aerosolImpactRank,
  assessAerosolTransparency,
  dewPointFromTemperatureHumidity,
} from "@photo-weather/shared";
import type {
  WeatherConfidenceByField,
  WeatherConfidenceByTarget,
  WeatherConflictFlag,
  WeatherDataBundle,
  WeatherProviderCode,
  WeatherSourceSummary,
} from "./types.js";
import { buildMultiSourceAgreementContext } from "./disagreement.js";
import {
  annotateSourceSummaryWithCloudLayerCoverage,
  resolveCloudLayerHourlyCoverage,
} from "./cloud-layer-coverage-resolver.js";

export type WeatherFusionInput = {
  readonly providerBundles: readonly WeatherDataBundle[];
  readonly target: ForecastTarget;
  readonly location: {
    readonly name?: string;
    readonly coordinates: Coordinates;
  };
  readonly forecastStart: string;
  readonly forecastEnd: string;
  readonly requestedForecastHours?: number;
  readonly terrainSummary?: TerrainProfileSummary;
  readonly selectedSpotElevationMeters?: number;
  readonly astroSummary?: unknown;
};

export type WeatherFusionResult = {
  readonly current?: NormalizedCurrentWeather;
  readonly fusedHourly: readonly NormalizedHourlyWeather[];
  readonly fusedDaily: readonly NormalizedDailyWeather[];
  readonly sourceSummaries: readonly WeatherSourceSummary[];
  readonly conflictFlags: readonly WeatherConflictFlag[];
  readonly confidenceByField: WeatherConfidenceByField;
  readonly confidenceByTarget: WeatherConfidenceByTarget;
  readonly recommendedPrimarySource: WeatherProviderCode;
  readonly dataStatusZh: string;
  readonly missingDataNotes: readonly string[];
  readonly fusionNotesZh: readonly string[];
  readonly generatedAt: string;
  readonly summary: WeatherFusionSummary;
};

const numericFields = [
  "cloudTotal",
  "cloudLow",
  "cloudMid",
  "cloudHigh",
  "visibility",
  "humidity",
  "dewPoint",
  "pressure",
  "windSpeed",
  "windGust",
  "precipitation",
  "precipitationProbability",
  "precipitationAmountMm",
  "rainAmountMm",
  "snowAmountMm",
] as const satisfies readonly (keyof NormalizedHourlyWeather)[];

const fieldConfidenceKeys = [
  "cloudTotal",
  "cloudLow",
  "cloudMid",
  "cloudHigh",
  "visibility",
  "humidity",
  "dewPoint",
  "wind",
  "precipitation",
  "pressure",
] as const satisfies readonly (keyof WeatherConfidenceByField)[];

const aerosolFieldKeys = [
  "aerosolOpticalDepth550",
  "pm25",
  "pm10",
  "dust",
  "aerosolObservedAt",
  "aerosolValidTime",
  "aerosolSourceResolution",
  "aerosolSourceResolutionHours",
  "aerosolAvailability",
  "aerosolConfidence",
  "aerosolSourceNoteZh",
] as const satisfies readonly (keyof NormalizedHourlyWeather)[];

const consensusEligibleFields = [
  "cloudTotal",
  "cloudLow",
  "cloudMid",
  "cloudHigh",
  "visibility",
  "humidity",
  "windSpeed",
  "windGust",
  "precipitation",
  "precipitationAmountMm",
  "rainAmountMm",
  "snowAmountMm",
  "precipitationProbability",
] as const satisfies readonly (typeof numericFields)[number][];

type ConsensusEligibleField = (typeof consensusEligibleFields)[number];

type FieldConsensusStrategy = "median" | "upper_percentile" | "lower_percentile";

export function fuseWeatherSources(input: WeatherFusionInput): WeatherFusionResult {
  // Different providers may label the very same instant in UTC or local time.
  // Preserve the first label; never round or merge distinct observation times.
  const labels = new Map<number, string>();
  const usableBundles = input.providerBundles
    .filter((bundle) => bundle.hourly.length > 0)
    .map((bundle) => ({
      ...bundle,
      hourly: bundle.hourly.map((hour) => {
        const stamp = Date.parse(hour.time);
        if (!Number.isFinite(stamp)) return hour;
        const first = labels.get(stamp);
        if (!first) labels.set(stamp, hour.time);
        return first && first !== hour.time ? { ...hour, time: first } : hour;
      }),
    }));
  if (usableBundles.length === 0) {
    return emptyFusionResult();
  }

  const openMeteoFamilyBundle = aggregateOpenMeteoFamily(usableBundles, input.target);
  const providerFamilyBundles = buildProviderFamilyBundles(usableBundles, openMeteoFamilyBundle);
  const primaryBundle = choosePrimaryBundle(providerFamilyBundles);
  const hourlyTimes = [
    ...new Set(providerFamilyBundles.flatMap((bundle) => bundle.hourly.map((hour) => hour.time))),
  ].sort((a, b) => Date.parse(a) - Date.parse(b));
  const baseConflictFlags = [...detectConflicts(providerFamilyBundles)];
  const multiSourceAgreementContext = buildMultiSourceAgreementContext({
    providerBundles: providerFamilyBundles,
    selectedSpotElevationMeters: input.selectedSpotElevationMeters,
    target: input.target,
    targetWindow: {
      startTime: input.forecastStart,
      endTime: input.forecastEnd,
    },
  });
  const baseFusedHourly = hourlyTimes
    .map((time) =>
      fuseHourlyAt(
        time,
        providerFamilyBundles,
        primaryBundle,
        input.target,
        input.selectedSpotElevationMeters,
      ),
    )
    .filter((hour): hour is NormalizedHourlyWeather => hour !== null);
  for (const hour of baseFusedHourly) {
    if (
      hour.windConflict &&
      !baseConflictFlags.some(
        (f) => f.time === hour.time && (f.field === "windSpeed" || f.field === "windGust"),
      )
    )
      baseConflictFlags.push({
        field: "windSpeed",
        time: hour.time,
        providers: [
          ...new Set(
            usableBundles
              .filter((b) => b.hourly.some((h) => h.time === hour.time))
              .map((b) => b.providerCode),
          ),
        ],
        severity: "medium",
        noteZh: "风况来源存在差异或异常，已按同源时次选取，缺项留空。",
      });
  }
  const providerFamilyCloudLayerCoverage = resolveCloudLayerHourlyCoverage({
    providerBundles: providerFamilyBundles,
    baseHourlyRows: baseFusedHourly,
    forecastHours: expectedForecastHours(input, baseFusedHourly.length),
    timezone: timezoneFromWeather(input.forecastStart),
  });
  const modelCloudLayerCoverage = resolveCloudLayerHourlyCoverage({
    providerBundles: usableBundles,
    baseHourlyRows: baseFusedHourly,
    forecastHours: expectedForecastHours(input, baseFusedHourly.length),
    timezone: timezoneFromWeather(input.forecastStart),
  });
  const cloudLayerCoverage = {
    ...providerFamilyCloudLayerCoverage,
    providerCoverageSummary: modelCloudLayerCoverage.providerCoverageSummary,
    fallbackSourcesUsed: modelCloudLayerCoverage.fallbackSourcesUsed,
    selectedPrimaryCloudLayerSource:
      modelCloudLayerCoverage.selectedPrimaryCloudLayerSource ??
      providerFamilyCloudLayerCoverage.selectedPrimaryCloudLayerSource,
  };
  const fusedHourly = cloudLayerCoverage.hourlyRows;
  const openMeteoFamilyHours = openMeteoFamilyBundle?.hourly ?? [];
  const multiModelConsensusDiagnostics = buildMultiModelConsensusDiagnostics(
    openMeteoFamilyHours,
    input,
  );
  const multiModelConflictFlags = buildMultiModelConflictFlags(openMeteoFamilyHours, input);
  const aerosolConflictFlags = buildAerosolConflictFlags(fusedHourly, input);
  const conflictFlags = [...baseConflictFlags, ...multiModelConflictFlags, ...aerosolConflictFlags];
  const aerosolDiagnostics = buildAerosolDiagnostics(fusedHourly);
  const transparencyPenaltyByTarget = buildTransparencyPenaltyByTarget(fusedHourly, input);
  const temperatureBundle =
    selectTemperatureCandidate(
      providerFamilyBundles.flatMap((bundle) =>
        bundle.hourly[0] ? [{ bundle, hour: bundle.hourly[0] }] : [],
      ),
      input.selectedSpotElevationMeters,
    )?.bundle ?? primaryBundle;
  const fusedDaily = fuseDailyByDate(providerFamilyBundles, temperatureBundle);
  const sourceSummaries = annotateSourceSummariesWithCoverage(
    usableBundles.map(sourceSummary),
    cloudLayerCoverage,
  );
  const confidenceByField = applyCloudLayerCoverageConfidence(
    buildConfidenceByField(providerFamilyBundles, baseConflictFlags),
    cloudLayerCoverage.fieldCoverageSummary,
  );
  const baseConfidenceByTarget = applyAerosolTargetConfidencePenalty(
    applyMultiModelTargetConfidencePenalty(
      applyProviderConfidenceFloor(
        buildConfidenceByTarget(confidenceByField, baseConflictFlags, input.terrainSummary),
        providerFamilyBundles,
        baseConflictFlags,
      ),
      multiModelConsensusDiagnostics.multiModelConfidencePenaltyByTarget,
    ),
    transparencyPenaltyByTarget,
  );
  const temperatureDisagreement = multiSourceAgreementContext.fieldDisagreements.find(
    (field) => field.field === "temperature",
  );
  const temperatureConfidenceCap =
    temperatureDisagreement?.level === "high"
      ? 0.49
      : temperatureDisagreement?.level === "medium"
        ? 0.69
        : 1;
  const confidenceByTarget = Object.fromEntries(
    Object.entries(baseConfidenceByTarget).map(([target, confidence]) => [
      target,
      Math.min(confidence, temperatureConfidenceCap),
    ]),
  ) as WeatherConfidenceByTarget;
  const missingDataNotes = [
    ...new Set([
      ...buildMissingDataNotes(confidenceByField, sourceSummaries),
      ...coverageMissingDataNotes(cloudLayerCoverage),
      ...(baseFusedHourly.some((h) => h.windConflict)
        ? ["部分时段风况来源有分歧或数据异常，请复核风速与阵风。"]
        : []),
      ...(temperatureConfidenceCap < 1
        ? multiSourceAgreementContext.keyWarningsZh.filter((note) => note.startsWith("气温"))
        : []),
    ]),
  ];
  const recommendedPrimarySource = primaryBundle.providerCode;
  const confidenceLevel = confidenceLevelFromScore(confidenceByTarget[input.target]);
  const dataStatusZh = buildDataStatus(providerFamilyBundles, confidenceLevel);
  const conflictStatusZh =
    conflictFlags.length === 0 ? "当前参与融合的数据源未识别到明显冲突" : "存在差异，请谨慎参考";
  const meteoblueBundle = usableBundles.find(
    (bundle) => bundle.providerCode === "meteoblue" && bundle.dataMode === "real",
  );
  const meteoblueMissingFields = meteoblueBundle ? collectBundleMissingFields(meteoblueBundle) : [];
  const professionalSourceStatus = meteoblueBundle
    ? meteoblueMissingFields.length > 0
      ? "专业增强：meteoblue 通过，部分字段缺失"
      : "专业增强：meteoblue 通过"
    : "专业增强：meteoblue 未启用";
  const fusionNotesZh = buildFusionNotes({
    usableBundles: providerFamilyBundles,
    conflictFlags,
    confidenceLevel,
    target: input.target,
    professionalSourceStatus,
  });

  return {
    current: fuseCurrent(
      usableBundles.find((bundle) => bundle.currentWeather?.dataKind === "observation") ??
        temperatureBundle,
      fusedHourly[0],
    ),
    fusedHourly,
    fusedDaily,
    sourceSummaries,
    conflictFlags,
    confidenceByField,
    confidenceByTarget,
    recommendedPrimarySource,
    dataStatusZh,
    missingDataNotes,
    fusionNotesZh,
    generatedAt: primaryBundle.generatedAt,
    summary: {
      primarySource: primaryBundle.providerLabelZh,
      auxiliarySources: providerFamilyBundles
        .filter((bundle) => bundle.providerCode !== primaryBundle.providerCode)
        .map((bundle) => bundle.providerLabelZh)
        .filter((label, index, labels) => labels.indexOf(label) === index),
      professionalSourceStatus,
      confidenceLevel,
      confidenceByTarget,
      transparencyPenaltyByTarget,
      conflictStatusZh,
      conflictFlagsCount: conflictFlags.length,
      aerosolConflictFlagsCount: aerosolConflictFlags.length,
      dataStatusZh,
      sourceSummaries,
      missingDataNotes,
      multiSourceAgreementContext,
      cloudLayerCoverage,
      aerosolDiagnostics,
      multiModelConsensusDiagnostics,
      providerFamilyCount: providerFamilyBundles.length,
      modelCount: usableBundles.filter((bundle) => bundle.providerCode === "open_meteo").length,
    },
  };
}

export function targetPriorityFields(target: ForecastTarget): readonly string[] {
  switch (target) {
    case "cloud_sea":
      return [
        "humidity",
        "dewPointSpread",
        "cloudLow",
        "visibility",
        "aerosolOpticalDepth550",
        "dust",
        "windSpeed",
        "windDirection",
        "precipitation",
        "terrain.elevationDiff",
        "terrain.valleyDirection",
      ];
    case "glow":
      return [
        "cloudLow",
        "cloudMid",
        "cloudHigh",
        "cloudTotal",
        "visibility",
        "aerosolOpticalDepth550",
        "pm25",
        "pm10",
        "dust",
        "precipitation",
        "wind",
        "astro.twilight",
        "terrain.horizonObstruction",
      ];
    case "astro":
      return [
        "cloudTotal",
        "cloudLow",
        "cloudMid",
        "cloudHigh",
        "visibility",
        "aerosolOpticalDepth550",
        "pm25",
        "pm10",
        "dust",
        "humidity",
        "precipitation",
        "astro.moonImpact",
        "lightPollution",
        "terrain.horizonObstruction",
      ];
    default:
      return [
        "cloudTotal",
        "visibility",
        "aerosolOpticalDepth550",
        "pm25",
        "pm10",
        "dust",
        "humidity",
        "wind",
        "precipitation",
        "pressure",
      ];
  }
}

function emptyFusionResult(): WeatherFusionResult {
  const confidenceByField = Object.fromEntries(
    fieldConfidenceKeys.map((field) => [field, 0]),
  ) as WeatherConfidenceByField;

  return {
    current: undefined,
    fusedHourly: [],
    fusedDaily: [],
    sourceSummaries: [],
    conflictFlags: [],
    confidenceByField,
    confidenceByTarget: {
      cloud_sea: 0,
      glow: 0,
      astro: 0,
      general: 0,
    },
    recommendedPrimarySource: "unavailable",
    dataStatusZh: "天气数据：证据不足",
    missingDataNotes: ["没有可用于融合的天气源。"],
    fusionNotesZh: ["未找到可用真实天气源，未生成天气结论。"],
    generatedAt: new Date().toISOString(),
    summary: {
      primarySource: "无可用真实天气源",
      auxiliarySources: [],
      professionalSourceStatus: "专业增强：meteoblue 未启用",
      confidenceLevel: "low",
      confidenceByTarget: {
        cloud_sea: 0,
        glow: 0,
        astro: 0,
        general: 0,
      },
      transparencyPenaltyByTarget: {
        cloud_sea: 0,
        glow: 0,
        astro: 0,
        general: 0,
      },
      conflictStatusZh: "仅有单一可用数据源，无法验证多源一致性",
      conflictFlagsCount: 0,
      aerosolConflictFlagsCount: 0,
      dataStatusZh: "天气数据：证据不足",
      sourceSummaries: [],
      multiSourceAgreementContext: buildMultiSourceAgreementContext({
        providerBundles: [],
        target: "general",
      }),
      aerosolDiagnostics: emptyAerosolDiagnostics(),
      missingDataNotes: ["没有可用于融合的天气源。"],
    },
  };
}

function expectedForecastHours(input: WeatherFusionInput, fallback: number): number {
  const start = Date.parse(input.forecastStart);
  const end = Date.parse(input.forecastEnd);
  const requested =
    typeof input.requestedForecastHours === "number" &&
    Number.isFinite(input.requestedForecastHours)
      ? Math.round(input.requestedForecastHours)
      : 0;
  if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
    return Math.max(1, requested, Math.round((end - start) / (60 * 60 * 1000)));
  }
  return Math.max(1, requested, fallback);
}

function timezoneFromWeather(_forecastStart: string): string {
  return "Asia/Shanghai";
}

function annotateSourceSummariesWithCoverage(
  summaries: readonly WeatherSourceSummary[],
  coverage: CloudLayerCoverageSummary,
): readonly WeatherSourceSummary[] {
  return summaries.map((summary) =>
    annotateSourceSummaryWithCloudLayerCoverage(
      summary,
      coverage.providerCoverageSummary.find(
        (providerCoverage) =>
          providerCoverage.providerId === summary.providerId ||
          (providerCoverage.providerCode === summary.providerCode &&
            providerCoverage.modelName === summary.modelName) ||
          (providerCoverage.providerCode === summary.providerCode && !summary.modelName),
      ),
    ),
  );
}

function applyCloudLayerCoverageConfidence(
  confidence: WeatherConfidenceByField,
  coverage: CloudLayerFieldCoverageSummary,
): WeatherConfidenceByField {
  const totalHours = Math.max(1, coverage.totalHours);
  return {
    ...confidence,
    cloudTotal: applyCoveragePenalty(
      confidence.cloudTotal,
      coverage.totalCloudCoverage / totalHours,
    ),
    cloudLow: applyCoveragePenalty(confidence.cloudLow, coverage.cloudLowCoverage / totalHours),
    cloudMid: applyCoveragePenalty(confidence.cloudMid, coverage.cloudMidCoverage / totalHours),
    cloudHigh: applyCoveragePenalty(confidence.cloudHigh, coverage.cloudHighCoverage / totalHours),
  };
}

function applyCoveragePenalty(confidence: number, coverageRatio: number): number {
  if (coverageRatio >= 0.9) {
    return confidence;
  }
  if (coverageRatio < 0.7) {
    return Math.min(confidence, 0.45);
  }
  return Math.min(confidence, 0.65);
}

function coverageMissingDataNotes(coverage: CloudLayerCoverageSummary): readonly string[] {
  const totalHours = Math.max(1, coverage.fieldCoverageSummary.totalHours);
  const layerRatio =
    Math.min(
      coverage.fieldCoverageSummary.cloudLowCoverage,
      coverage.fieldCoverageSummary.cloudMidCoverage,
      coverage.fieldCoverageSummary.cloudHighCoverage,
    ) / totalHours;
  return layerRatio < 0.9 ? [coverage.userFacingCoverageNoteZh] : [];
}

function fuseCurrent(
  primaryBundle: WeatherDataBundle,
  firstFusedHour: NormalizedHourlyWeather | undefined,
): NormalizedCurrentWeather | undefined {
  const current = primaryBundle.currentWeather;
  if (current && (current.dataKind === "observation" || !firstFusedHour)) {
    if (
      current.windGust != null &&
      (!Number.isFinite(current.windGust) ||
        current.windGust < current.windSpeed ||
        current.windGust > 180)
    ) {
      return {
        ...current,
        windGust: null,
        missingFields: [...new Set([...(current.missingFields ?? []), "windGust"])],
      };
    }
    return current;
  }

  if (!primaryBundle.currentWeather && !firstFusedHour) {
    return undefined;
  }

  const primary = primaryBundle.currentWeather;
  const hour = firstFusedHour;
  const wind =
    hour && (!primary || Date.parse(primary.observedAt) === Date.parse(hour.time)) ? hour : primary;
  const gust = wind?.windGust;
  const windGust = gust != null && wind && gust >= wind.windSpeed && gust <= 180 ? gust : null;
  const missing = new Set([...(primary?.missingFields ?? []), ...(hour?.missingFields ?? [])]);
  for (const [field, value] of [
    ["windSpeed", wind?.windSpeed],
    ["windDirection", wind?.windDirection],
    ["windGust", windGust],
  ] as const) {
    missing.delete("invalid:" + field);
    if (value == null) missing.add(field);
    else missing.delete(field);
  }
  const requireCurrentNumber = (field: string, ...candidates: unknown[]): number => {
    const value = candidates.find(hasUsableNumber);
    if (typeof value !== "number") {
      throw new Error(`融合后的当前天气缺少必需字段 ${field}。`);
    }
    return value;
  };
  const thermodynamics = coherentThermodynamics({
    temperature: requireCurrentNumber("temperature", primary?.temperature, hour?.temperature),
    humidity: requireCurrentNumber("humidity", primary?.humidity, hour?.humidity),
    dewPoint: (primary ? primary.dewPoint : hour?.dewPoint) ?? null,
  });

  return {
    dataKind: "forecast",
    providerCode: primaryBundle.providerCode,
    providerLabelZh: primaryBundle.providerLabelZh,
    dataMode: primaryBundle.dataMode,
    observedAt: primary?.observedAt ?? hour?.time ?? primaryBundle.generatedAt,
    temperature: requireCurrentNumber("temperature", primary?.temperature, hour?.temperature),
    feelsLike: primary?.feelsLike ?? hour?.feelsLike ?? null,
    humidity: requireCurrentNumber("humidity", primary?.humidity, hour?.humidity),
    dewPoint: thermodynamics.values.dewPoint,
    dewPointSpread: thermodynamics.values.dewPointSpread,
    windSpeed: requireCurrentNumber("windSpeed", wind?.windSpeed),
    windDirection: wind?.windDirection ?? null,
    windGust,
    pressure: primary?.pressure ?? hour?.pressure ?? null,
    visibility: primary?.visibility ?? hour?.visibility ?? null,
    cloudTotal: primary?.cloudTotal ?? hour?.cloudTotal ?? null,
    cloudLow: primary?.cloudLow ?? hour?.cloudLow ?? null,
    cloudMid: primary?.cloudMid ?? hour?.cloudMid ?? null,
    cloudHigh: primary?.cloudHigh ?? hour?.cloudHigh ?? null,
    aerosolOpticalDepth550:
      primary?.aerosolOpticalDepth550 ??
      hour?.aerosolOpticalDepth550 ??
      primary?.airQuality?.aerosolOpticalDepth550 ??
      null,
    pm25: primary?.pm25 ?? hour?.pm25 ?? primary?.airQuality?.pm25 ?? null,
    pm10: primary?.pm10 ?? hour?.pm10 ?? primary?.airQuality?.pm10 ?? null,
    dust: primary?.dust ?? hour?.dust ?? primary?.airQuality?.dust ?? null,
    aerosolObservedAt: primary?.aerosolObservedAt ?? hour?.aerosolObservedAt,
    aerosolValidTime:
      primary?.aerosolValidTime ?? hour?.aerosolValidTime ?? primary?.airQuality?.aerosolValidTime,
    aerosolSourceResolution:
      primary?.aerosolSourceResolution ??
      hour?.aerosolSourceResolution ??
      primary?.airQuality?.aerosolSourceResolution,
    aerosolSourceResolutionHours:
      primary?.aerosolSourceResolutionHours ?? hour?.aerosolSourceResolutionHours,
    aerosolAvailability:
      primary?.aerosolAvailability ??
      hour?.aerosolAvailability ??
      primary?.airQuality?.aerosolAvailability,
    aerosolConfidence:
      primary?.aerosolConfidence ??
      hour?.aerosolConfidence ??
      primary?.airQuality?.aerosolConfidence,
    aerosolSourceNoteZh: primary?.aerosolSourceNoteZh ?? hour?.aerosolSourceNoteZh,
    precipitation: primary?.precipitation ?? hour?.precipitation ?? null,
    precipitationAmountMm:
      primary?.precipitationAmountMm ??
      hour?.precipitationAmountMm ??
      primary?.precipitation ??
      hour?.precipitation ??
      null,
    rainAmountMm: primary?.rainAmountMm ?? hour?.rainAmountMm ?? null,
    snowAmountMm: primary?.snowAmountMm ?? hour?.snowAmountMm ?? null,
    precipitationProbability:
      primary?.precipitationProbability ?? hour?.precipitationProbability ?? null,
    precipitationProbabilityPercent:
      primary?.precipitationProbabilityPercent ??
      hour?.precipitationProbabilityPercent ??
      primary?.precipitationProbability ??
      hour?.precipitationProbability ??
      null,
    precipitationType: primary?.precipitationType ?? hour?.precipitationType,
    rawVisibilityKm:
      primary?.rawVisibilityKm ??
      hour?.rawVisibilityKm ??
      primary?.visibility ??
      hour?.visibility ??
      null,
    photographyTransparencyScore:
      primary?.photographyTransparencyScore ?? hour?.photographyTransparencyScore,
    transparencyGrade: primary?.transparencyGrade ?? hour?.transparencyGrade,
    cloudFogObstructionRisk: primary?.cloudFogObstructionRisk ?? hour?.cloudFogObstructionRisk,
    exposedRidgeWindRisk: primary?.exposedRidgeWindRisk ?? hour?.exposedRidgeWindRisk,
    mountainFeelsLikeC: primary?.mountainFeelsLikeC ?? hour?.mountainFeelsLikeC,
    tripodStabilityRisk: primary?.tripodStabilityRisk ?? hour?.tripodStabilityRisk,
    windChillNoteZh: primary?.windChillNoteZh ?? hour?.windChillNoteZh,
    clothingRiskNoteZh: primary?.clothingRiskNoteZh ?? hour?.clothingRiskNoteZh,
    rawTemperature: primary?.rawTemperature ?? hour?.rawTemperature,
    elevationAdjustedTemperature:
      primary?.elevationAdjustedTemperature ?? hour?.elevationAdjustedTemperature,
    temperatureAdjustment: primary?.temperatureAdjustment ?? hour?.temperatureAdjustment,
    providerElevationMeters: primary?.providerElevationMeters ?? hour?.providerElevationMeters,
    selectedSpotElevationMeters:
      primary?.selectedSpotElevationMeters ?? hour?.selectedSpotElevationMeters,
    elevationDifferenceMeters:
      primary?.elevationDifferenceMeters ?? hour?.elevationDifferenceMeters,
    terrainAdjustmentApplied: primary?.terrainAdjustmentApplied ?? hour?.terrainAdjustmentApplied,
    terrainAdjustmentReason: primary?.terrainAdjustmentReason ?? hour?.terrainAdjustmentReason,
    weatherTextZh: primary?.weatherTextZh ?? hour?.weatherTextZh ?? null,
    weatherCode: primary?.weatherCode ?? hour?.weatherCode ?? null,
    airQuality: primary?.airQuality ?? currentAirQualityFromHour(hour),
    missingFields: [...missing].filter(
      (field) => field !== "dewPoint" && field !== "dewPointSpread",
    ),
    estimatedFields: [
      ...new Set([...(primary?.estimatedFields ?? []), ...(hour?.estimatedFields ?? [])]),
      ...(thermodynamics.derived ? ["dewPoint", "dewPointSpread"] : []),
    ],
  };
}

function choosePrimaryBundle(bundles: readonly WeatherDataBundle[]): WeatherDataBundle {
  const realBundles = bundles.filter((bundle) => bundle.dataMode === "real");
  return (
    realBundles.find((bundle) => bundle.providerCode === "qweather") ??
    realBundles.find((bundle) => bundle.providerCode === "meteoblue") ??
    bundles.find((bundle) => bundle.providerCode === "qweather") ??
    bundles[0]!
  );
}

function buildProviderFamilyBundles(
  bundles: readonly WeatherDataBundle[],
  openMeteoFamilyBundle: WeatherDataBundle | undefined,
): readonly WeatherDataBundle[] {
  return [
    ...bundles.filter((bundle) => bundle.providerCode !== "open_meteo"),
    ...(openMeteoFamilyBundle ? [openMeteoFamilyBundle] : []),
  ];
}

function aggregateOpenMeteoFamily(
  bundles: readonly WeatherDataBundle[],
  target: ForecastTarget,
): WeatherDataBundle | undefined {
  const modelBundles = bundles.filter((bundle) => bundle.providerCode === "open_meteo");
  if (modelBundles.length === 0) {
    return undefined;
  }

  const primaryBundle = modelBundles[0]!;
  const hourlyTimes = [
    ...new Set(modelBundles.flatMap((bundle) => bundle.hourly.map((hour) => hour.time))),
  ].sort((a, b) => Date.parse(a) - Date.parse(b));
  const baseHourly = hourlyTimes
    .map((time) => fuseHourlyAt(time, modelBundles, primaryBundle, target))
    .filter((hour): hour is NormalizedHourlyWeather => hour !== null)
    .map((hour) => ({
      ...hour,
      providerCode: "open_meteo",
      providerLabelZh: "Open-Meteo",
    }));
  const hourly = resolveCloudLayerHourlyCoverage({
    providerBundles: modelBundles,
    baseHourlyRows: baseHourly,
    forecastHours: Math.max(1, baseHourly.length),
    timezone: timezoneFromWeather(primaryBundle.generatedAt),
  }).hourlyRows;
  const modelNames = modelBundles
    .map((bundle) => sourceSummary(bundle).modelName)
    .filter((modelName): modelName is string => Boolean(modelName));
  const missingFields = [...new Set(modelBundles.flatMap(collectBundleMissingFields))];
  const dataMode = modelBundles.some((bundle) => bundle.dataMode === "real")
    ? "real"
    : primaryBundle.dataMode;

  return {
    ...primaryBundle,
    current: primaryBundle.current,
    currentWeather: fuseCurrent(primaryBundle, hourly[0]),
    hourly,
    daily: fuseDailyByDate(modelBundles, primaryBundle),
    alerts: modelBundles.flatMap((bundle) => bundle.alerts),
    airQuality: modelBundles.find((bundle) => bundle.airQuality)?.airQuality,
    providerCode: "open_meteo",
    providerLabelZh: "Open-Meteo",
    dataMode,
    missingFields,
    sourceSummaries: [
      {
        providerId: "open_meteo:family",
        providerCode: "open_meteo",
        providerLabelZh: "Open-Meteo",
        dataMode,
        enabled: true,
        realCallEnabled: dataMode === "real",
        attempted: true,
        success: true,
        status: "available",
        availableFields: [
          ...new Set(modelBundles.flatMap((bundle) => sourceSummary(bundle).availableFields)),
        ],
        missingFields,
        sourceFamily: "open_meteo",
        modelFamily: "open_meteo",
        returnedHours: hourly.length,
        messageZh: `Open-Meteo family aggregate (${modelNames.length || modelBundles.length} models)`,
      },
    ],
  };
}

function fuseHourlyAt(
  time: string,
  bundles: readonly WeatherDataBundle[],
  primaryBundle: WeatherDataBundle,
  target: ForecastTarget,
  selectedSpotElevationMeters?: number,
): NormalizedHourlyWeather | null {
  const candidates = bundles
    .map((bundle) => ({
      bundle,
      hour: bundle.hourly.find((point) => point.time === time),
    }))
    .filter(
      (candidate): candidate is { bundle: WeatherDataBundle; hour: NormalizedHourlyWeather } =>
        Boolean(candidate.hour),
    );
  const primaryHour =
    candidates.find((candidate) => candidate.bundle.providerCode === primaryBundle.providerCode)
      ?.hour ?? candidates[0]?.hour;
  if (!primaryHour) {
    return null;
  }

  const next: Record<string, unknown> = { ...primaryHour };
  const missingFields = new Set<string>(primaryHour.missingFields ?? []);
  const estimatedFields = new Set<string>(primaryHour.estimatedFields ?? []);
  const fieldMetadata: NormalizedWeatherFieldMetadataMap = {
    ...(primaryHour.fieldMetadata ?? {}),
  };
  const preferredCloudGroup = selectPreferredCloudLayerGroup(candidates, target);

  for (const field of numericFields) {
    if (field === "humidity" || field === "dewPoint") continue;
    const selected =
      selectConsensusFieldValue(field, candidates, primaryHour, target) ??
      (isCloudLayerGroupField(field) && preferredCloudGroup
        ? selectCloudLayerGroupField(field, preferredCloudGroup)
        : selectFieldValue(field, candidates, primaryHour));
    if (selected.value !== undefined) {
      next[field] = selected.value;
    }
    fieldMetadata[field] = {
      value: selected.value ?? null,
      providerCode: selected.providerCode,
      providerLabelZh: selected.providerLabelZh,
      estimated: selected.estimated,
      missingReason:
        selected.value === null || selected.value === undefined
          ? "provider_field_missing"
          : undefined,
      providerElevationMeters: selected.providerElevationMeters,
      selectedSpotElevationMeters: selected.selectedSpotElevationMeters,
      elevationDifferenceMeters: selected.elevationDifferenceMeters,
      modelCount: selected.modelCount,
      providerCount: selected.providerCount,
      minValue: selected.minValue,
      maxValue: selected.maxValue,
      medianValue: selected.medianValue,
      spread: selected.spread,
      consensusStrategy: selected.consensusStrategy,
      sourceId: selected.sourceId,
      modelName: selected.modelName,
      basis: selected.basis,
    };
    if (selected.estimated) {
      estimatedFields.add(field);
    } else {
      estimatedFields.delete(field);
    }
    if (selected.value === null || selected.value === undefined) {
      missingFields.add(field);
    } else {
      missingFields.delete(field);
    }
  }

  const wind = chooseWind(candidates, primaryHour, Number(next.windSpeed));
  if (!wind) return null;
  applyWind(wind, next, fieldMetadata, missingFields, estimatedFields);

  // Temperature, humidity and dew point describe one air mass at one elevation.
  // Never combine a point temperature with another model's grid dew point.
  const temperatureHour =
    selectTemperatureCandidate(candidates, selectedSpotElevationMeters)?.hour ?? primaryHour;
  const thermodynamics = coherentThermodynamics(temperatureHour);
  Object.assign(next, thermodynamics.values);
  for (const field of [
    "feelsLike",
    "providerElevationMeters",
    "selectedSpotElevationMeters",
    "elevationDifferenceMeters",
    "temperatureAdjustment",
    "terrainAdjustmentApplied",
    "terrainAdjustmentReason",
  ] as const) {
    next[field] = temperatureHour[field];
  }
  for (const field of ["temperature", "humidity", "dewPoint", "dewPointSpread"] as const) {
    missingFields.delete(field);
    const estimated = field.startsWith("dewPoint") && thermodynamics.derived;
    if (estimated) estimatedFields.add(field);
    else if (!temperatureHour.estimatedFields?.includes(field)) estimatedFields.delete(field);
    fieldMetadata[field] = {
      ...temperatureHour.fieldMetadata?.[field],
      value: thermodynamics.values[field],
      providerCode: temperatureHour.providerCode,
      providerLabelZh: temperatureHour.providerLabelZh,
      providerElevationMeters: temperatureHour.providerElevationMeters,
      estimated: estimated || Boolean(temperatureHour.estimatedFields?.includes(field)),
    };
  }

  const aerosolFields = selectAerosolFields(candidates, primaryHour);
  next.precipitationProbabilityPercent = next.precipitationProbability;
  next.precipitationAmountMm = next.precipitation;
  if (aerosolFields) {
    for (const key of aerosolFieldKeys) {
      if (aerosolFields[key] !== undefined) {
        next[key] = aerosolFields[key];
        missingFields.delete(key);
      }
    }
  }
  applyAerosolTransparencyToFusedHour(next);

  return {
    ...(next as NormalizedHourlyWeather),
    providerCode: primaryBundle.providerCode,
    providerLabelZh: primaryBundle.providerLabelZh,
    dataMode: primaryBundle.dataMode,
    missingFields: [...missingFields],
    estimatedFields: estimatedFields.size > 0 ? [...estimatedFields] : undefined,
    fieldMetadata,
  };
}

/** Prefer a source actually representing the mountain viewpoint, not an unknown valley grid. */
function selectTemperatureCandidate(candidates: readonly HourlyCandidate[], elevation?: number) {
  if (!Number.isFinite(elevation) || elevation! < 800) return undefined;
  return candidates
    .filter(
      (c) =>
        Number.isFinite(c.hour.providerElevationMeters) &&
        Math.abs(c.hour.providerElevationMeters! - elevation!) <= 150 &&
        !isNormalizedFieldMissing(c.hour, "temperature") &&
        !isNormalizedFieldMissing(c.hour, "humidity"),
    )
    .sort(
      (a, b) =>
        Math.abs(a.hour.providerElevationMeters! - elevation!) -
        Math.abs(b.hour.providerElevationMeters! - elevation!),
    )[0];
}

function coherentThermodynamics(
  hour: Pick<NormalizedHourlyWeather, "temperature" | "humidity" | "dewPoint">,
) {
  const humidity = Math.min(100, Math.max(0, hour.humidity));
  const derivedDewPoint = dewPointFromTemperatureHumidity(hour.temperature, humidity);
  const derived = !Number.isFinite(hour.dewPoint) || Math.abs(hour.dewPoint! - derivedDewPoint) > 2;
  const dewPoint = Math.round((derived ? derivedDewPoint : hour.dewPoint!) * 10) / 10;
  return {
    derived,
    values: {
      temperature: hour.temperature,
      humidity,
      dewPoint,
      dewPointSpread: Math.round((hour.temperature - dewPoint) * 10) / 10,
    },
  };
}

function selectAerosolFields(
  candidates: readonly HourlyCandidate[],
  primaryHour: NormalizedHourlyWeather,
): Partial<NormalizedHourlyWeather> | undefined {
  const source = hasAerosolSignal(primaryHour)
    ? primaryHour
    : candidates.find((candidate) => hasAerosolSignal(candidate.hour))?.hour;
  if (!source) {
    return undefined;
  }

  return {
    aerosolOpticalDepth550: source.aerosolOpticalDepth550,
    pm25: source.pm25,
    pm10: source.pm10,
    dust: source.dust,
    aerosolObservedAt: source.aerosolObservedAt,
    aerosolValidTime: source.aerosolValidTime,
    aerosolSourceResolution: source.aerosolSourceResolution,
    aerosolSourceResolutionHours: source.aerosolSourceResolutionHours,
    aerosolAvailability: source.aerosolAvailability,
    aerosolConfidence: source.aerosolConfidence,
    aerosolSourceNoteZh: source.aerosolSourceNoteZh,
  };
}

function hasAerosolSignal(hour: NormalizedHourlyWeather | undefined): boolean {
  if (!hour || hour.aerosolAvailability === "unavailable") {
    return false;
  }

  return (
    hasUsableNumber(hour.aerosolOpticalDepth550) ||
    hasUsableNumber(hour.pm25) ||
    hasUsableNumber(hour.pm10) ||
    hasUsableNumber(hour.dust)
  );
}

function currentAirQualityFromHour(
  hour: NormalizedHourlyWeather | undefined,
): NormalizedCurrentWeather["airQuality"] {
  if (!hasAerosolSignal(hour)) {
    return null;
  }

  return {
    pm25: hour?.pm25 ?? undefined,
    pm10: hour?.pm10 ?? undefined,
    aerosolOpticalDepth550: hour?.aerosolOpticalDepth550 ?? null,
    dust: hour?.dust ?? null,
    aerosolValidTime: hour?.aerosolValidTime,
    aerosolSourceResolution: hour?.aerosolSourceResolution,
    aerosolAvailability: hour?.aerosolAvailability,
    aerosolConfidence: hour?.aerosolConfidence,
  };
}

type HourlyCandidate = {
  readonly bundle: WeatherDataBundle;
  readonly hour: NormalizedHourlyWeather;
};

type SelectedNumericField = {
  readonly value: number | null | undefined;
  readonly providerCode: string;
  readonly providerLabelZh?: string;
  readonly estimated: boolean;
  readonly providerElevationMeters?: number;
  readonly selectedSpotElevationMeters?: number;
  readonly elevationDifferenceMeters?: number;
  readonly modelCount?: number;
  readonly providerCount?: number;
  readonly minValue?: number;
  readonly maxValue?: number;
  readonly medianValue?: number;
  readonly spread?: number;
  readonly consensusStrategy?: string;
  readonly sourceId?: string;
  readonly modelName?: string;
  readonly basis?: "explicit_layer" | "total_cloud" | "fallback_same_field" | "missing";
};

function isCloudLayerGroupField(
  field: (typeof numericFields)[number],
): field is "cloudTotal" | "cloudLow" | "cloudMid" | "cloudHigh" {
  return (
    field === "cloudTotal" || field === "cloudLow" || field === "cloudMid" || field === "cloudHigh"
  );
}

function selectPreferredCloudLayerGroup(
  candidates: readonly HourlyCandidate[],
  _target: ForecastTarget,
): HourlyCandidate | undefined {
  const openMeteoCandidates = candidates.filter(
    (candidate) => candidate.bundle.providerCode === "open_meteo",
  );
  const completeOpenMeteo = openMeteoCandidates.find((candidate) =>
    hasCompleteCloudLayerGroup(candidate.hour),
  );
  if (completeOpenMeteo) {
    return completeOpenMeteo;
  }

  const partialOpenMeteo = openMeteoCandidates.find(
    (candidate) =>
      !isNormalizedFieldMissing(candidate.hour, "cloudTotal") &&
      hasUsableNumber(candidate.hour.cloudTotal),
  );
  if (partialOpenMeteo) {
    return partialOpenMeteo;
  }

  return candidates.find((candidate) => hasCompleteCloudLayerGroup(candidate.hour));
}

function hasCompleteCloudLayerGroup(hour: NormalizedHourlyWeather): boolean {
  return (
    !["cloudTotal", "cloudLow", "cloudMid", "cloudHigh"].some((field) =>
      isNormalizedFieldMissing(hour, field),
    ) &&
    hasUsableNumber(hour.cloudTotal) &&
    hasUsableNumber(hour.cloudLow) &&
    hasUsableNumber(hour.cloudMid) &&
    hasUsableNumber(hour.cloudHigh)
  );
}

function hasUsableNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function selectConsensusFieldValue(
  field: (typeof numericFields)[number],
  candidates: readonly HourlyCandidate[],
  primaryHour: NormalizedHourlyWeather,
  target: ForecastTarget,
): SelectedNumericField | undefined {
  if (!isConsensusEligibleField(field)) {
    return undefined;
  }

  // Use the same complete source set for all four cloud fields. A total from
  // QWeather must not be mixed with layers only supplied by other models.
  const completeCloudCandidates = isCloudLayerGroupField(field)
    ? candidates.filter((c) => hasCompleteCloudLayerGroup(c.hour))
    : [];
  const fieldCandidates = completeCloudCandidates.length ? completeCloudCandidates : candidates;
  const values = fieldCandidates
    .map((candidate) => {
      const value = consensusValueForField(candidate.hour, field);
      if (value === null || !isConsensusCandidateUsable(candidate)) {
        return null;
      }
      return {
        candidate,
        value,
        sourceKey: consensusSourceKey(candidate),
        providerCode: candidate.bundle.providerCode,
        estimated: candidate.hour.estimatedFields?.includes(field) ?? false,
      };
    })
    .filter(
      (
        entry,
      ): entry is {
        readonly candidate: HourlyCandidate;
        readonly value: number;
        readonly sourceKey: string;
        readonly providerCode: WeatherProviderCode;
        readonly estimated: boolean;
      } => entry !== null,
    );

  const sourceKeys = new Set(values.map((entry) => entry.sourceKey));
  if (values.length < 2 || sourceKeys.size < 2) {
    return undefined;
  }

  const providerCodes = new Set(values.map((entry) => entry.providerCode));
  const numericValues = values.map((entry) => entry.value);
  const stats = numericStats(numericValues);
  const strategy = consensusStrategyForField(field, target, stats.spread);
  const selectedValue = clampConsensusValue(
    field,
    strategy === "upper_percentile"
      ? percentile(numericValues, 0.75)
      : strategy === "lower_percentile"
        ? percentile(numericValues, 0.25)
        : stats.median,
  );
  const reference =
    values.find((entry) => entry.candidate.hour === primaryHour)?.candidate ?? values[0]!.candidate;
  const withinOpenMeteoFamily =
    providerCodes.size === 1 && values.every((entry) => entry.providerCode === "open_meteo");
  const openMeteoInternalMetadata = values
    .filter((entry) => entry.providerCode === "open_meteo")
    .map((entry) => entry.candidate.hour.fieldMetadata?.[field])
    .find((metadata) => (metadata?.modelCount ?? 0) >= 2);

  return {
    value: selectedValue,
    providerCode: "multi_model",
    providerLabelZh: "多模型融合",
    estimated: values.every((entry) => entry.estimated),
    providerElevationMeters: reference.hour.providerElevationMeters,
    selectedSpotElevationMeters:
      reference.hour.selectedSpotElevationMeters ??
      reference.bundle.terrainMetadata?.selectedSpotElevationMeters,
    elevationDifferenceMeters:
      reference.hour.elevationDifferenceMeters ??
      reference.bundle.terrainMetadata?.elevationDifferenceMeters,
    modelCount: withinOpenMeteoFamily
      ? sourceKeys.size
      : openMeteoInternalMetadata?.modelCount ??
        (values.some((entry) => entry.providerCode === "open_meteo") ? 1 : 0),
    providerCount: providerCodes.size,
    minValue: withinOpenMeteoFamily
      ? stats.min
      : openMeteoInternalMetadata?.minValue ??
        values.find((entry) => entry.providerCode === "open_meteo")?.value,
    maxValue: withinOpenMeteoFamily
      ? stats.max
      : openMeteoInternalMetadata?.maxValue ??
        values.find((entry) => entry.providerCode === "open_meteo")?.value,
    medianValue: withinOpenMeteoFamily
      ? stats.median
      : openMeteoInternalMetadata?.medianValue ??
        values.find((entry) => entry.providerCode === "open_meteo")?.value,
    spread: withinOpenMeteoFamily ? stats.spread : openMeteoInternalMetadata?.spread ?? 0,
    consensusStrategy: strategy,
  };
}

function isConsensusEligibleField(
  field: (typeof numericFields)[number],
): field is ConsensusEligibleField {
  return (consensusEligibleFields as readonly string[]).includes(field);
}

function isConsensusCandidateUsable(candidate: HourlyCandidate): boolean {
  return candidate.bundle.dataMode !== "mock" && candidate.bundle.dataMode !== "demo";
}

function consensusValueForField(
  hour: NormalizedHourlyWeather,
  field: ConsensusEligibleField,
): number | null {
  if (isNormalizedFieldMissing(hour, field)) {
    return null;
  }
  if (field === "visibility") {
    return asNumber(hour.rawVisibilityKm ?? hour.visibility);
  }
  if (field === "precipitationAmountMm") {
    return asNumber(hour.precipitationAmountMm ?? hour.precipitation);
  }
  if (field === "precipitation") {
    return asNumber(hour.precipitation ?? hour.precipitationAmountMm);
  }
  if (field === "precipitationProbability") {
    return asNumber(hour.precipitationProbabilityPercent ?? hour.precipitationProbability);
  }
  return asNumber(hour[field]);
}

function consensusStrategyForField(
  field: ConsensusEligibleField,
  target: ForecastTarget,
  spread: number,
): FieldConsensusStrategy {
  // Risk belongs in scoring. Different quantiles per layer create a cloud
  // column that no model predicted (e.g. low cloud above total cloud).
  if (isCloudLayerGroupField(field)) return "median";
  const highSpread = spread >= consensusSpreadThreshold(field);
  if (!highSpread) {
    return "median";
  }

  if (
    field === "visibility" &&
    (target === "cloud_sea" || target === "glow" || target === "astro")
  ) {
    return "lower_percentile";
  }
  if (field === "humidity" && target === "cloud_sea") {
    return "upper_percentile";
  }
  if (
    field === "windSpeed" ||
    field === "windGust" ||
    field === "precipitation" ||
    field === "precipitationAmountMm" ||
    field === "rainAmountMm" ||
    field === "snowAmountMm" ||
    field === "precipitationProbability"
  ) {
    return "upper_percentile";
  }

  return "median";
}

function consensusSpreadThreshold(field: ConsensusEligibleField): number {
  switch (field) {
    case "cloudTotal":
      return 30;
    case "cloudLow":
      return 25;
    case "cloudMid":
    case "cloudHigh":
      return 35;
    case "visibility":
      return 8;
    case "humidity":
      return 20;
    case "windSpeed":
      return 4;
    case "windGust":
      return 6;
    case "precipitationProbability":
      return 35;
    case "precipitation":
    case "precipitationAmountMm":
    case "rainAmountMm":
    case "snowAmountMm":
      return 2;
    default:
      return 20;
  }
}

function clampConsensusValue(field: ConsensusEligibleField, value: number): number {
  const rounded = round1(value);
  if (
    field === "cloudTotal" ||
    field === "cloudLow" ||
    field === "cloudMid" ||
    field === "cloudHigh" ||
    field === "humidity" ||
    field === "precipitationProbability"
  ) {
    return Math.min(100, Math.max(0, rounded));
  }
  if (
    field === "visibility" ||
    field === "windSpeed" ||
    field === "windGust" ||
    field === "precipitation" ||
    field === "precipitationAmountMm" ||
    field === "rainAmountMm" ||
    field === "snowAmountMm"
  ) {
    return Math.max(0, rounded);
  }
  return rounded;
}

function consensusSourceKey(candidate: HourlyCandidate): string {
  const summary = sourceSummary(candidate.bundle);
  if (summary?.providerId) {
    return summary.providerId;
  }
  if (summary?.modelName) {
    return `${candidate.bundle.providerCode}:${summary.modelName}`;
  }
  const metadataModel = Object.values(candidate.hour.fieldMetadata ?? {}).find(
    (metadata) => metadata?.modelName,
  )?.modelName;
  return metadataModel
    ? `${candidate.bundle.providerCode}:${metadataModel}`
    : candidate.bundle.providerCode;
}

function numericStats(values: readonly number[]): {
  readonly min: number;
  readonly max: number;
  readonly median: number;
  readonly spread: number;
} {
  const sorted = [...values].sort((left, right) => left - right);
  const min = sorted[0] ?? 0;
  const max = sorted.at(-1) ?? min;
  return {
    min: round1(min),
    max: round1(max),
    median: round1(median(sorted)),
    spread: round1(max - min),
  };
}

function median(sortedOrUnsorted: readonly number[]): number {
  const sorted = [...sortedOrUnsorted].sort((left, right) => left - right);
  if (sorted.length === 0) {
    return 0;
  }
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[middle]!;
  }
  return ((sorted[middle - 1] ?? sorted[middle]!) + sorted[middle]!) / 2;
}

function percentile(values: readonly number[], ratio: number): number {
  const sorted = [...values].sort((left, right) => left - right);
  if (sorted.length === 0) {
    return 0;
  }
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * ratio) - 1));
  return sorted[index]!;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function selectCloudLayerGroupField(
  field: "cloudTotal" | "cloudLow" | "cloudMid" | "cloudHigh",
  candidate: HourlyCandidate,
): SelectedNumericField {
  const value = candidate.hour[field] ?? null;
  const metadata = candidate.hour.fieldMetadata?.[field];

  return {
    value,
    providerCode: metadata?.providerCode ?? candidate.bundle.providerCode,
    providerLabelZh: metadata?.providerLabelZh ?? candidate.bundle.providerLabelZh,
    estimated: candidate.hour.estimatedFields?.includes(field) ?? false,
    providerElevationMeters: candidate.hour.providerElevationMeters,
    selectedSpotElevationMeters:
      candidate.hour.selectedSpotElevationMeters ??
      candidate.bundle.terrainMetadata?.selectedSpotElevationMeters,
    elevationDifferenceMeters:
      candidate.hour.elevationDifferenceMeters ??
      candidate.bundle.terrainMetadata?.elevationDifferenceMeters,
    modelCount: metadata?.modelCount,
    providerCount: metadata?.providerCount,
    minValue: metadata?.minValue,
    maxValue: metadata?.maxValue,
    medianValue: metadata?.medianValue,
    spread: metadata?.spread,
    consensusStrategy: metadata?.consensusStrategy,
    sourceId: metadata?.sourceId,
    modelName: metadata?.modelName,
    basis: metadata?.basis,
  };
}

function selectFieldValue(
  field: (typeof numericFields)[number],
  candidates: readonly {
    readonly bundle: WeatherDataBundle;
    readonly hour: NormalizedHourlyWeather;
  }[],
  primaryHour: NormalizedHourlyWeather,
): SelectedNumericField {
  const providerOrder = capabilityOrderForField(field);
  const sorted = [...candidates].sort(
    (left, right) =>
      providerRank(left.bundle.providerCode, providerOrder) -
      providerRank(right.bundle.providerCode, providerOrder),
  );

  const selected = sorted.find(
    (candidate) =>
      !isNormalizedFieldMissing(candidate.hour, field) &&
      candidate.hour[field] !== null &&
      candidate.hour[field] !== undefined,
  );
  if (!selected) {
    return {
      value: primaryHour[field] as number | null | undefined,
      providerCode: primaryHour.providerCode,
      providerLabelZh: primaryHour.providerLabelZh,
      estimated: false,
      providerElevationMeters: primaryHour.providerElevationMeters,
      selectedSpotElevationMeters: primaryHour.selectedSpotElevationMeters,
      elevationDifferenceMeters: primaryHour.elevationDifferenceMeters,
    };
  }
  const metadata = selected.hour.fieldMetadata?.[field];

  return {
    value: selected.hour[field] as number | null | undefined,
    providerCode: metadata?.providerCode ?? selected.bundle.providerCode,
    providerLabelZh: metadata?.providerLabelZh ?? selected.bundle.providerLabelZh,
    estimated: selected.hour.estimatedFields?.includes(field) ?? false,
    providerElevationMeters: selected.hour.providerElevationMeters,
    selectedSpotElevationMeters:
      selected.hour.selectedSpotElevationMeters ??
      selected.bundle.terrainMetadata?.selectedSpotElevationMeters,
    elevationDifferenceMeters:
      selected.hour.elevationDifferenceMeters ??
      selected.bundle.terrainMetadata?.elevationDifferenceMeters,
    modelCount: metadata?.modelCount,
    providerCount: metadata?.providerCount,
    minValue: metadata?.minValue,
    maxValue: metadata?.maxValue,
    medianValue: metadata?.medianValue,
    spread: metadata?.spread,
    consensusStrategy: metadata?.consensusStrategy,
    sourceId: metadata?.sourceId,
    modelName: metadata?.modelName,
    basis: metadata?.basis,
  };
}

function capabilityOrderForField(field: string): readonly WeatherProviderCode[] {
  if (
    field === "cloudLow" ||
    field === "cloudMid" ||
    field === "cloudHigh" ||
    field === "dewPoint" ||
    field === "visibility" ||
    field === "pressure"
  ) {
    return ["meteoblue", "open_meteo", "qweather", "mock"];
  }

  if (field === "precipitationProbability") {
    return ["open_meteo", "qweather", "meteoblue", "mock"];
  }

  if (field === "precipitation" || field === "precipitationAmountMm") {
    return ["meteoblue", "open_meteo", "qweather", "mock"];
  }

  if (field === "cloudTotal") {
    return ["meteoblue", "qweather", "open_meteo", "mock"];
  }

  return ["qweather", "meteoblue", "open_meteo", "mock"];
}

function providerRank(
  providerCode: WeatherProviderCode,
  order: readonly WeatherProviderCode[],
): number {
  const index = order.indexOf(providerCode);
  return index === -1 ? order.length : index;
}

function detectConflicts(bundles: readonly WeatherDataBundle[]): readonly WeatherConflictFlag[] {
  const flags: WeatherConflictFlag[] = [];
  const times = [...new Set(bundles.flatMap((bundle) => bundle.hourly.map((hour) => hour.time)))];
  const thresholds: Partial<Record<(typeof numericFields)[number], number>> = {
    cloudTotal: 30,
    cloudLow: 30,
    cloudMid: 30,
    cloudHigh: 30,
    visibility: 8,
    humidity: 20,
    dewPoint: 5,
    pressure: 6,
    windSpeed: 5,
    windGust: 7,
    precipitationProbability: 35,
    precipitation: 8,
    precipitationAmountMm: 8,
  };

  for (const time of times) {
    for (const field of numericFields) {
      const threshold = thresholds[field];
      if (!threshold) {
        continue;
      }

      const values = bundles
        .map((bundle) => ({
          providerCode: bundle.providerCode,
          value: valueForConflict(
            bundle.hourly.find((hour) => hour.time === time),
            field,
          ),
        }))
        .filter(
          (entry): entry is { providerCode: WeatherProviderCode; value: number } =>
            entry.value !== null,
        );
      if (values.length < 2) {
        continue;
      }

      const min = Math.min(...values.map((entry) => entry.value));
      const max = Math.max(...values.map((entry) => entry.value));
      if (max - min >= threshold) {
        flags.push({
          field,
          time,
          providers: values.map((entry) => entry.providerCode),
          severity: max - min >= threshold * 1.5 ? "high" : "medium",
          noteZh: `${field} 在多个天气源之间差异较大，当前判断需要谨慎参考。`,
        });
      }
    }
  }

  return flags;
}

function buildMultiModelConflictFlags(
  hours: readonly NormalizedHourlyWeather[],
  input: Pick<WeatherFusionInput, "target" | "forecastStart" | "forecastEnd">,
): readonly WeatherConflictFlag[] {
  const flags: WeatherConflictFlag[] = [];
  const relevantHours = relevantHoursForTarget(hours, input.target, input);

  for (const hour of relevantHours) {
    const providers = [providerCodeForFlag(hour.providerCode)];
    const cloudTotal = consensusSpreadForField(hour, "cloudTotal");
    if (isHighConsensusSpread("cloudTotal", cloudTotal)) {
      flags.push({
        field: "multi_model_cloud_total_spread",
        time: hour.time,
        providers,
        severity: consensusSeverity("cloudTotal", cloudTotal),
        noteZh: "多模型云量判断存在差异，建议临近复核。",
      });
    }

    const lowCloud = consensusSpreadForField(hour, "cloudLow");
    if (isHighConsensusSpread("cloudLow", lowCloud)) {
      flags.push({
        field: "multi_model_low_cloud_obstruction_spread",
        time: hour.time,
        providers,
        severity: consensusSeverity("cloudLow", lowCloud),
        noteZh: "低云遮挡判断分歧较大，不建议盲目强推荐。",
      });
    }

    const midHigh = maxConsensusSpread(hour, ["cloudMid", "cloudHigh"]);
    if (midHigh !== null && midHigh >= consensusSpreadThreshold("cloudMid")) {
      flags.push({
        field: "multi_model_mid_high_cloud_spread",
        time: hour.time,
        providers,
        severity: midHigh >= consensusSpreadThreshold("cloudMid") * 1.5 ? "high" : "medium",
        noteZh: "云层分层判断存在差异，建议临近复核。",
      });
    }

    const visibility = consensusSpreadForField(hour, "visibility");
    if (isHighConsensusSpread("visibility", visibility)) {
      flags.push({
        field: "multi_model_visibility_spread",
        time: hour.time,
        providers,
        severity: consensusSeverity("visibility", visibility),
        noteZh: "透明度与云层判断存在差异，建议现场复核。",
      });
    }

    const precipitationSeverity = consensusGroupSeverity(hour, [
      "precipitation",
      "precipitationAmountMm",
      "rainAmountMm",
      "snowAmountMm",
      "precipitationProbability",
    ]);
    if (precipitationSeverity) {
      flags.push({
        field: "multi_model_precipitation_spread",
        time: hour.time,
        providers,
        severity: precipitationSeverity,
        noteZh: "降水判断存在多模型差异，建议临近复核。",
      });
    }

    const windSeverity = consensusGroupSeverity(hour, ["windSpeed", "windGust"]);
    if (windSeverity) {
      flags.push({
        field: "multi_model_wind_spread",
        time: hour.time,
        providers,
        severity: windSeverity,
        noteZh: "风速判断存在多模型差异，建议保守评估脚架和暴露山脊风险。",
      });
    }

    const humidity = consensusSpreadForField(hour, "humidity");
    if (isHighConsensusSpread("humidity", humidity)) {
      flags.push({
        field: "multi_model_humidity_spread",
        time: hour.time,
        providers,
        severity: consensusSeverity("humidity", humidity),
        noteZh: "湿度与雾气判断存在差异，建议结合现场观测复核。",
      });
    }
  }

  return flags.slice(0, 48);
}

function buildMultiModelConsensusDiagnostics(
  hours: readonly NormalizedHourlyWeather[],
  input: Pick<WeatherFusionInput, "forecastStart" | "forecastEnd">,
): WeatherMultiModelConsensusDiagnostics {
  const consensusFields = new Set<string>();
  let multiModelConsensusHours = 0;
  let multiModelHighSpreadHours = 0;

  for (const hour of hours) {
    const fieldsForHour = consensusEligibleFields.filter(
      (field) => consensusMetadataForField(hour, field) !== undefined,
    );
    if (fieldsForHour.length === 0) {
      continue;
    }

    multiModelConsensusHours += 1;
    for (const field of fieldsForHour) {
      consensusFields.add(field);
    }
    if (
      fieldsForHour.some((field) =>
        isHighConsensusSpread(field, consensusSpreadForField(hour, field)),
      )
    ) {
      multiModelHighSpreadHours += 1;
    }
  }

  return {
    multiModelConsensusHours,
    multiModelConsensusFields: [...consensusFields].sort(),
    multiModelHighSpreadHours,
    multiModelCloudSpreadMax: maxConsensusSpreadAcrossHours(hours, [
      "cloudTotal",
      "cloudMid",
      "cloudHigh",
    ]),
    multiModelLowCloudSpreadMax: maxConsensusSpreadAcrossHours(hours, ["cloudLow"]),
    multiModelVisibilitySpreadMax: maxConsensusSpreadAcrossHours(hours, ["visibility"]),
    multiModelConfidencePenaltyByTarget: {
      cloud_sea: robustTargetMultiModelPenalty(hours, "cloud_sea", input),
      glow: robustTargetMultiModelPenalty(hours, "glow", input),
      astro: robustTargetMultiModelPenalty(hours, "astro", input),
      general: robustTargetMultiModelPenalty(hours, "general", input),
    },
  };
}

function robustTargetMultiModelPenalty(
  hours: readonly NormalizedHourlyWeather[],
  target: ForecastTarget,
  input: Pick<WeatherFusionInput, "forecastStart" | "forecastEnd">,
): number {
  const penalties = relevantHoursForTarget(hours, target, input)
    .map((hour) => multiModelPenaltyForHour(hour, target))
    .filter((penalty) => penalty > 0)
    .sort((left, right) => left - right);

  if (penalties.length === 0) {
    return 0;
  }

  const index =
    penalties.length <= 2
      ? penalties.length - 1
      : Math.min(penalties.length - 1, Math.ceil(penalties.length * 0.8) - 1);
  return clampConfidence(penalties[index] ?? 0);
}

function multiModelPenaltyForHour(hour: NormalizedHourlyWeather, target: ForecastTarget): number {
  if (target === "cloud_sea") {
    const penalty =
      spreadPenalty(hour, "cloudLow", 0.05, 0.08) +
      spreadPenalty(hour, "humidity", 0.04, 0.07) +
      spreadPenalty(hour, "visibility", 0.05, 0.08) +
      Math.max(
        spreadPenalty(hour, "windSpeed", 0.04, 0.06),
        spreadPenalty(hour, "windGust", 0.03, 0.05),
      ) +
      maxSpreadPenalty(
        hour,
        ["precipitation", "precipitationAmountMm", "rainAmountMm", "snowAmountMm"],
        0.04,
        0.06,
      ) +
      (poorVisibilityAndHighHumidity(hour) ? 0.05 : 0);
    return round2(Math.min(0.18, penalty));
  }

  if (target === "glow") {
    const penalty =
      spreadPenalty(hour, "cloudLow", 0.07, 0.11) +
      spreadPenalty(hour, "cloudTotal", 0.04, 0.07) +
      maxSpreadPenalty(hour, ["cloudMid", "cloudHigh"], 0.04, 0.07) +
      spreadPenalty(hour, "visibility", 0.03, 0.05) +
      maxSpreadPenalty(
        hour,
        ["precipitation", "precipitationAmountMm", "precipitationProbability"],
        0.03,
        0.05,
      );
    return round2(Math.min(0.2, penalty));
  }

  if (target === "astro") {
    const penalty =
      spreadPenalty(hour, "cloudTotal", 0.08, 0.12) +
      spreadPenalty(hour, "cloudLow", 0.05, 0.08) +
      maxSpreadPenalty(hour, ["cloudMid", "cloudHigh"], 0.05, 0.08) +
      spreadPenalty(hour, "visibility", 0.03, 0.05);
    return round2(Math.min(0.22, penalty));
  }

  const penalty =
    spreadPenalty(hour, "cloudTotal", 0.03, 0.05) +
    spreadPenalty(hour, "visibility", 0.03, 0.05) +
    spreadPenalty(hour, "humidity", 0.03, 0.04) +
    Math.max(
      spreadPenalty(hour, "windSpeed", 0.03, 0.04),
      spreadPenalty(hour, "windGust", 0.03, 0.04),
    ) +
    maxSpreadPenalty(
      hour,
      ["precipitation", "precipitationAmountMm", "precipitationProbability"],
      0.03,
      0.04,
    );
  return round2(Math.min(0.12, penalty));
}

function spreadPenalty(
  hour: NormalizedHourlyWeather,
  field: ConsensusEligibleField,
  mediumPenalty: number,
  highPenalty: number,
): number {
  const spread = consensusSpreadForField(hour, field);
  if (!isHighConsensusSpread(field, spread)) {
    return 0;
  }
  return consensusSeverity(field, spread) === "high" ? highPenalty : mediumPenalty;
}

function maxSpreadPenalty(
  hour: NormalizedHourlyWeather,
  fields: readonly ConsensusEligibleField[],
  mediumPenalty: number,
  highPenalty: number,
): number {
  return Math.max(...fields.map((field) => spreadPenalty(hour, field, mediumPenalty, highPenalty)));
}

function poorVisibilityAndHighHumidity(hour: NormalizedHourlyWeather): boolean {
  const visibility = asNumber(hour.rawVisibilityKm ?? hour.visibility);
  const humidity = asNumber(hour.humidity);
  return visibility !== null && visibility <= 5 && humidity !== null && humidity >= 90;
}

function consensusMetadataForField(hour: NormalizedHourlyWeather, field: ConsensusEligibleField) {
  const metadata = hour.fieldMetadata?.[field];
  return metadata?.providerCode === "multi_model" && (metadata.modelCount ?? 0) >= 2
    ? metadata
    : undefined;
}

function consensusSpreadForField(
  hour: NormalizedHourlyWeather,
  field: ConsensusEligibleField,
): number | null {
  const spread = consensusMetadataForField(hour, field)?.spread;
  return typeof spread === "number" && Number.isFinite(spread) ? spread : null;
}

function isHighConsensusSpread(field: ConsensusEligibleField, spread: number | null): boolean {
  return spread !== null && spread >= consensusSpreadThreshold(field);
}

function consensusSeverity(
  field: ConsensusEligibleField,
  spread: number | null,
): WeatherConflictFlag["severity"] {
  if (spread === null) {
    return "low";
  }
  return spread >= consensusSpreadThreshold(field) * 1.5 ? "high" : "medium";
}

function consensusGroupSeverity(
  hour: NormalizedHourlyWeather,
  fields: readonly ConsensusEligibleField[],
): WeatherConflictFlag["severity"] | undefined {
  let hasMedium = false;
  for (const field of fields) {
    const spread = consensusSpreadForField(hour, field);
    if (!isHighConsensusSpread(field, spread)) {
      continue;
    }
    if (consensusSeverity(field, spread) === "high") {
      return "high";
    }
    hasMedium = true;
  }
  return hasMedium ? "medium" : undefined;
}

function maxConsensusSpread(
  hour: NormalizedHourlyWeather,
  fields: readonly ConsensusEligibleField[],
): number | null {
  const values = fields
    .map((field) => consensusSpreadForField(hour, field))
    .filter((value): value is number => value !== null);
  return values.length > 0 ? Math.max(...values) : null;
}

function maxConsensusSpreadAcrossHours(
  hours: readonly NormalizedHourlyWeather[],
  fields: readonly ConsensusEligibleField[],
): number | null {
  const values = hours
    .map((hour) => maxConsensusSpread(hour, fields))
    .filter((value): value is number => value !== null);
  return values.length > 0 ? round1(Math.max(...values)) : null;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function fuseDailyByDate(
  bundles: readonly WeatherDataBundle[],
  primaryBundle: WeatherDataBundle,
): readonly NormalizedDailyWeather[] {
  const dates = [
    ...new Set(bundles.flatMap((bundle) => bundle.daily.map((day) => day.date))),
  ].sort();
  return dates
    .map(
      (date) =>
        primaryBundle.daily.find((day) => day.date === date) ??
        bundles.flatMap((bundle) => bundle.daily).find((day) => day.date === date),
    )
    .filter((day): day is NormalizedDailyWeather => Boolean(day));
}

function sourceSummary(bundle: WeatherDataBundle): WeatherSourceSummary {
  const existing = bundle.sourceSummaries?.find(
    (summary) => summary.providerCode === bundle.providerCode,
  );
  const missingFields = collectBundleMissingFields(bundle);
  const availableFields = [
    ...new Set(
      numericFields.filter((field) =>
        bundle.hourly.some(
          (hour) => !isNormalizedFieldMissing(hour, field) && asNumber(hour[field]) !== null,
        ),
      ),
    ),
  ];

  const base: WeatherSourceSummary = {
    providerCode: bundle.providerCode,
    providerLabelZh: bundle.providerLabelZh,
    dataMode: bundle.dataMode,
    enabled: true,
    realCallEnabled: bundle.dataMode === "real",
    attempted: true,
    success: true,
    partial: bundle.providerCode === "meteoblue" && missingFields.length > 0,
    status: "available",
    availableFields,
    extractedFields: availableFields,
    missingFields,
    generatedAt: bundle.generatedAt,
    providerElevationMeters: bundle.terrainMetadata?.providerElevationMeters,
    providerElevationSource: bundle.terrainMetadata?.providerElevationSource,
    providerElevationKnown: bundle.terrainMetadata?.providerElevationKnown,
    selectedSpotElevationMeters: bundle.terrainMetadata?.selectedSpotElevationMeters,
    elevationDifferenceMeters: bundle.terrainMetadata?.elevationDifferenceMeters,
    terrainAdjustmentApplied: bundle.terrainMetadata?.terrainAdjustmentApplied,
    terrainAdjustmentReason: bundle.terrainMetadata?.terrainAdjustmentReason,
    dayCorrectionRatio: bundle.terrainMetadata?.dayCorrectionRatio,
    nightCorrectionRatio: bundle.terrainMetadata?.nightCorrectionRatio,
    messageZh:
      bundle.providerCode === "meteoblue" && missingFields.length > 0
        ? "meteoblue 通过，部分字段缺失。"
        : `${bundle.providerLabelZh} 通过。`,
  };

  return {
    ...base,
    ...existing,
    status: existing?.status ?? base.status,
    availableFields: existing?.availableFields ?? base.availableFields,
    extractedFields: existing?.extractedFields ?? existing?.availableFields ?? base.extractedFields,
    missingFields: existing?.missingFields ?? base.missingFields,
    messageZh: existing?.messageZh ?? base.messageZh,
    success: existing?.success ?? base.success,
    partial: existing?.partial ?? base.partial,
    attempted: existing?.attempted ?? base.attempted,
    enabled: existing?.enabled ?? base.enabled,
    realCallEnabled: existing?.realCallEnabled ?? base.realCallEnabled,
  };
}

function collectBundleMissingFields(bundle: WeatherDataBundle): readonly string[] {
  return [
    ...new Set([
      ...(bundle.missingFields ?? []),
      ...bundle.hourly.flatMap((hour) => hour.missingFields ?? []),
      ...bundle.daily.flatMap((day) => day.missingFields ?? []),
    ]),
  ];
}

function buildConfidenceByField(
  bundles: readonly WeatherDataBundle[],
  conflicts: readonly WeatherConflictFlag[],
): WeatherConfidenceByField {
  const result = Object.fromEntries(
    fieldConfidenceKeys.map((field) => {
      const sourceCount = countSourcesForConfidenceField(bundles, field);
      const agreementBonus = sourceCount >= 2 ? 0.15 : 0;
      const sourcePenalty = sourceCount === 0 ? 0.5 : sourceCount === 1 ? 0.15 : 0;
      const conflictPenalty = conflicts.some((flag) => fieldMatchesConfidenceKey(flag.field, field))
        ? 0.25
        : 0;
      return [field, clampConfidence(0.72 + agreementBonus - sourcePenalty - conflictPenalty)];
    }),
  ) as WeatherConfidenceByField;

  return result;
}

function countSourcesForConfidenceField(
  bundles: readonly WeatherDataBundle[],
  field: keyof WeatherConfidenceByField,
): number {
  if (field === "precipitation") {
    return bundles.filter((bundle) =>
      bundle.hourly.some(
        (hour) =>
          (!isNormalizedFieldMissing(hour, "precipitationProbability") &&
            asNumber(hour.precipitationProbability) !== null) ||
          (!isNormalizedFieldMissing(hour, "precipitation") &&
            asNumber(hour.precipitation) !== null) ||
          (!isNormalizedFieldMissing(hour, "precipitationAmountMm") &&
            asNumber(hour.precipitationAmountMm) !== null),
      ),
    ).length;
  }
  const sourceField = field === "wind" ? "windSpeed" : field;
  return bundles.filter((bundle) =>
    bundle.hourly.some(
      (hour) =>
        !isNormalizedFieldMissing(hour, sourceField) &&
        asNumber(hour[sourceField as keyof NormalizedHourlyWeather]) !== null,
    ),
  ).length;
}

function valueForConflict(
  hour: NormalizedHourlyWeather | undefined,
  field: (typeof numericFields)[number],
): number | null {
  return !hour || isNormalizedFieldMissing(hour, field) ? null : asNumber(hour[field]);
}

function isNormalizedFieldMissing(hour: NormalizedHourlyWeather, field: string): boolean {
  return (hour.missingFields ?? []).some(
    (missing) => missing === field || missing === `invalid:${field}`,
  );
}

function fieldMatchesConfidenceKey(field: string, key: keyof WeatherConfidenceByField): boolean {
  const spreadField = confidenceFieldForSpreadFlag(field);
  if (spreadField) {
    return spreadField === key;
  }
  if (key === "wind") {
    return field === "windSpeed" || field === "windGust" || field === "windDirection";
  }
  if (key === "precipitation") {
    return (
      field === "precipitation" ||
      field === "precipitationProbability" ||
      field === "precipitationAmountMm" ||
      field === "rainAmountMm" ||
      field === "snowAmountMm"
    );
  }
  return field === key;
}

function confidenceFieldForSpreadFlag(field: string): keyof WeatherConfidenceByField | undefined {
  switch (field) {
    case "multi_model_cloud_total_spread":
      return "cloudTotal";
    case "multi_model_low_cloud_obstruction_spread":
      return "cloudLow";
    case "multi_model_mid_high_cloud_spread":
      return "cloudMid";
    case "multi_model_visibility_spread":
      return "visibility";
    case "multi_model_precipitation_spread":
      return "precipitation";
    case "multi_model_wind_spread":
      return "wind";
    case "multi_model_humidity_spread":
      return "humidity";
    default:
      return undefined;
  }
}

function buildConfidenceByTarget(
  field: WeatherConfidenceByField,
  conflicts: readonly WeatherConflictFlag[],
  terrainSummary: TerrainProfileSummary | undefined,
): WeatherConfidenceByTarget {
  const terrainBonus = terrainSummary ? 0.05 : 0;
  const conflictPenalty = conflicts.length > 0 ? Math.min(0.2, conflicts.length * 0.03) : 0;
  return {
    cloud_sea: clampConfidence(
      average([field.humidity, field.dewPoint, field.cloudLow, field.visibility, field.wind]) +
        terrainBonus -
        conflictPenalty,
    ),
    glow: clampConfidence(
      average([
        field.cloudLow,
        field.cloudMid,
        field.cloudHigh,
        field.cloudTotal,
        field.visibility,
      ]) - conflictPenalty,
    ),
    astro: clampConfidence(
      average([
        field.cloudTotal,
        field.cloudLow,
        field.cloudMid,
        field.cloudHigh,
        field.visibility,
      ]) - conflictPenalty,
    ),
    general: clampConfidence(
      average([
        field.cloudTotal,
        field.visibility,
        field.humidity,
        field.wind,
        field.precipitation,
      ]) - conflictPenalty,
    ),
  };
}

function applyProviderConfidenceFloor(
  confidenceByTarget: WeatherConfidenceByTarget,
  bundles: readonly WeatherDataBundle[],
  conflicts: readonly WeatherConflictFlag[],
): WeatherConfidenceByTarget {
  const hasQWeather = bundles.some(
    (bundle) => bundle.providerCode === "qweather" && bundle.dataMode === "real",
  );
  const hasOpenMeteo = bundles.some(
    (bundle) => bundle.providerCode === "open_meteo" && bundle.dataMode === "real",
  );
  const hasMajorConflict = conflicts.some((flag) => flag.severity === "high");
  if (!hasQWeather || !hasOpenMeteo || hasMajorConflict) {
    return confidenceByTarget;
  }

  return {
    cloud_sea: Math.max(confidenceByTarget.cloud_sea, 0.55),
    glow: Math.max(confidenceByTarget.glow, 0.55),
    astro: Math.max(confidenceByTarget.astro, 0.55),
    general: Math.max(confidenceByTarget.general, 0.55),
  };
}

function applyMultiModelTargetConfidencePenalty(
  confidenceByTarget: WeatherConfidenceByTarget,
  penaltyByTarget: Partial<Record<ForecastTarget, number>>,
): WeatherConfidenceByTarget {
  return {
    cloud_sea: clampConfidence(confidenceByTarget.cloud_sea - (penaltyByTarget.cloud_sea ?? 0)),
    glow: clampConfidence(confidenceByTarget.glow - (penaltyByTarget.glow ?? 0)),
    astro: clampConfidence(confidenceByTarget.astro - (penaltyByTarget.astro ?? 0)),
    general: clampConfidence(confidenceByTarget.general - (penaltyByTarget.general ?? 0)),
  };
}

function applyAerosolTargetConfidencePenalty(
  confidenceByTarget: WeatherConfidenceByTarget,
  transparencyPenaltyByTarget: WeatherConfidenceByTarget,
): WeatherConfidenceByTarget {
  return {
    cloud_sea: clampConfidence(
      confidenceByTarget.cloud_sea - transparencyPenaltyByTarget.cloud_sea,
    ),
    glow: clampConfidence(confidenceByTarget.glow - transparencyPenaltyByTarget.glow),
    astro: clampConfidence(confidenceByTarget.astro - transparencyPenaltyByTarget.astro),
    general: clampConfidence(confidenceByTarget.general - transparencyPenaltyByTarget.general),
  };
}

function buildTransparencyPenaltyByTarget(
  hours: readonly NormalizedHourlyWeather[],
  input: Pick<WeatherFusionInput, "forecastStart" | "forecastEnd">,
): WeatherConfidenceByTarget {
  return {
    cloud_sea: confidencePenaltyFromAerosolPoints(
      robustTargetAerosolPenalty(hours, "cloud_sea", input),
      "cloud_sea",
    ),
    glow: confidencePenaltyFromAerosolPoints(
      robustTargetAerosolPenalty(hours, "glow", input),
      "glow",
    ),
    astro: confidencePenaltyFromAerosolPoints(
      robustTargetAerosolPenalty(hours, "astro", input),
      "astro",
    ),
    general: confidencePenaltyFromAerosolPoints(
      robustTargetAerosolPenalty(hours, "general", input),
      "general",
    ),
  };
}

function robustTargetAerosolPenalty(
  hours: readonly NormalizedHourlyWeather[],
  target: ForecastTarget,
  input: Pick<WeatherFusionInput, "forecastStart" | "forecastEnd">,
): number {
  const penalties = relevantHoursForTarget(hours, target, input)
    .map((hour) => {
      const assessment = assessAerosolTransparency(hour);
      if (!assessment.available || assessment.aerosolSignalCount === 0) {
        return 0;
      }
      if (target === "glow") {
        return assessment.glowPenalty;
      }
      if (target === "astro") {
        return assessment.astroPenalty;
      }
      if (target === "cloud_sea") {
        return assessment.cloudSeaPenalty;
      }
      return assessment.scorePenalty;
    })
    .filter((penalty) => penalty > 0)
    .sort((left, right) => right - left);

  if (penalties.length === 0) {
    return 0;
  }
  if (penalties.length <= 2) {
    return penalties[0] ?? 0;
  }

  const robustIndex = Math.max(0, Math.ceil(penalties.length * 0.2) - 1);
  return penalties[Math.min(robustIndex, penalties.length - 1)] ?? 0;
}

function confidencePenaltyFromAerosolPoints(points: number, target: ForecastTarget): number {
  if (points <= 0) {
    return 0;
  }
  const rate = target === "glow" || target === "astro" ? 0.008 : 0.006;
  const maxPenalty =
    target === "astro" ? 0.24 : target === "glow" ? 0.22 : target === "general" ? 0.16 : 0.12;
  return clampConfidence(Math.min(maxPenalty, points * rate));
}

function buildAerosolConflictFlags(
  hours: readonly NormalizedHourlyWeather[],
  input: Pick<WeatherFusionInput, "target" | "forecastStart" | "forecastEnd">,
): readonly WeatherConflictFlag[] {
  const flags: WeatherConflictFlag[] = [];
  for (const hour of relevantHoursForTarget(hours, input.target, input)) {
    const assessment = assessAerosolTransparency(hour);
    if (
      !assessment.available ||
      assessment.aerosolSignalCount === 0 ||
      aerosolImpactRank(assessment.transparencyImpact) < aerosolImpactRank("suppressed")
    ) {
      continue;
    }

    const severity = assessment.transparencyImpact === "poor" ? "high" : "medium";
    const providers = [providerCodeForFlag(hour.providerCode)];
    flags.push({
      field: "aerosolTransparency",
      time: hour.time,
      providers,
      severity,
      noteZh:
        assessment.reasonsZh[0] ?? "空气透明度受气溶胶影响，霞光、星空和远山层次需要临近复核。",
    });

    const visibility = asNumber(hour.rawVisibilityKm ?? hour.visibility);
    if (visibility !== null && visibility >= 15) {
      flags.push({
        field: "aerosolVisibilityMismatch",
        time: hour.time,
        providers,
        severity,
        noteZh: "能见度数值较好，但大气散射、颗粒物或沙尘显示空气透明度可能受抑制。",
      });
    }

    if (targetAerosolPenalty(assessment, input.target) > 0) {
      flags.push({
        field: `${input.target}.aerosolSuppression`,
        time: hour.time,
        providers,
        severity,
        noteZh: "当前拍摄窗口存在气溶胶压制信号，目标置信度已下调。",
      });
    }
  }

  return flags.slice(0, 24);
}

function buildAerosolDiagnostics(
  hours: readonly NormalizedHourlyWeather[],
): WeatherAerosolDiagnostics {
  const assessments = hours.map((hour) => assessAerosolTransparency(hour));
  return {
    aerosolHoursAvailable: assessments.filter((assessment) => assessment.aerosolSignalCount > 0)
      .length,
    aerosolSuppressedHours: assessments.filter(
      (assessment) =>
        assessment.aerosolSignalCount > 0 &&
        aerosolImpactRank(assessment.transparencyImpact) >= aerosolImpactRank("suppressed"),
    ).length,
    aerosolPoorHours: assessments.filter(
      (assessment) =>
        assessment.aerosolSignalCount > 0 &&
        aerosolImpactRank(assessment.transparencyImpact) >= aerosolImpactRank("poor"),
    ).length,
    maxAerosolOpticalDepth550: maxFiniteRounded(hours, (hour) => hour.aerosolOpticalDepth550, 3),
    maxPm25: maxFiniteRounded(hours, (hour) => hour.pm25, 1),
    maxPm10: maxFiniteRounded(hours, (hour) => hour.pm10, 1),
    maxDust: maxFiniteRounded(hours, (hour) => hour.dust, 1),
  };
}

function emptyAerosolDiagnostics(): WeatherAerosolDiagnostics {
  return {
    aerosolHoursAvailable: 0,
    aerosolSuppressedHours: 0,
    aerosolPoorHours: 0,
    maxAerosolOpticalDepth550: null,
    maxPm25: null,
    maxPm10: null,
    maxDust: null,
  };
}

function applyAerosolTransparencyToFusedHour(row: Record<string, unknown>): void {
  const assessment = assessAerosolTransparency(row as AerosolTransparencyInputLike);
  if (!assessment.available || assessment.scorePenalty <= 0) {
    return;
  }

  const existingScore = asNumber(row.photographyTransparencyScore);
  const adjustedScore =
    existingScore === null ? null : clampScoreValue(existingScore - assessment.scorePenalty);
  if (adjustedScore !== null) {
    row.photographyTransparencyScore = adjustedScore;
    row.transparencyGrade = downgradeTransparencyGrade(
      typeof row.transparencyGrade === "string"
        ? row.transparencyGrade
        : transparencyGradeFromScoreValue(adjustedScore),
      assessment.transparencyImpact,
    );
  } else if (typeof row.transparencyGrade === "string") {
    row.transparencyGrade = downgradeTransparencyGrade(
      row.transparencyGrade,
      assessment.transparencyImpact,
    );
  }

  row.cloudFogObstructionRisk = strongerCloudFogRisk(
    typeof row.cloudFogObstructionRisk === "string" ? row.cloudFogObstructionRisk : undefined,
    assessment.transparencyImpact,
  );

  const sourceNotes = Array.isArray(row.sourceNotes)
    ? row.sourceNotes.filter((note): note is string => typeof note === "string")
    : [];
  row.sourceNotes = [...new Set([...sourceNotes, ...assessment.reasonsZh])];
}

type AerosolTransparencyInputLike = Parameters<typeof assessAerosolTransparency>[0];

function targetAerosolPenalty(
  assessment: ReturnType<typeof assessAerosolTransparency>,
  target: ForecastTarget,
): number {
  if (target === "glow") {
    return assessment.glowPenalty;
  }
  if (target === "astro") {
    return assessment.astroPenalty;
  }
  if (target === "cloud_sea") {
    return assessment.cloudSeaPenalty;
  }
  return assessment.scorePenalty;
}

function relevantHoursForTarget(
  hours: readonly NormalizedHourlyWeather[],
  target: ForecastTarget,
  input: Pick<WeatherFusionInput, "forecastStart" | "forecastEnd">,
): readonly NormalizedHourlyWeather[] {
  const rangeHours = hoursForForecastRange(hours, input.forecastStart, input.forecastEnd);
  if (target === "general") {
    return rangeHours.slice(0, Math.max(1, Math.min(24, rangeHours.length)));
  }

  const targetHours = rangeHours.filter((hour) => {
    const localHour = localHourInShanghai(hour.time);
    if (localHour === null) {
      return false;
    }
    if (target === "glow") {
      return (localHour >= 4 && localHour <= 8) || (localHour >= 16 && localHour <= 20);
    }
    if (target === "astro") {
      return localHour >= 20 || localHour <= 5;
    }
    return localHour >= 3 && localHour <= 10;
  });

  return targetHours.length > 0 ? targetHours : rangeHours;
}

function hoursForForecastRange(
  hours: readonly NormalizedHourlyWeather[],
  forecastStart: string,
  forecastEnd: string,
): readonly NormalizedHourlyWeather[] {
  const start = Date.parse(forecastStart);
  const end = Date.parse(forecastEnd);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
    return hours;
  }

  const filtered = hours.filter((hour) => {
    const timestamp = Date.parse(hour.time);
    return Number.isFinite(timestamp) && timestamp >= start && timestamp <= end;
  });
  return filtered.length > 0 ? filtered : hours;
}

function localHourInShanghai(time: string): number | null {
  const timestamp = Date.parse(time);
  if (!Number.isFinite(timestamp)) {
    return null;
  }

  const value = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Shanghai",
    hour: "2-digit",
    hourCycle: "h23",
  }).format(new Date(timestamp));
  const hour = Number.parseInt(value, 10);
  return Number.isFinite(hour) ? hour : null;
}

function providerCodeForFlag(value: string | undefined): WeatherProviderCode {
  return value === "qweather" || value === "open_meteo" || value === "meteoblue" || value === "mock"
    ? value
    : "open_meteo";
}

function maxFiniteRounded(
  hours: readonly NormalizedHourlyWeather[],
  select: (hour: NormalizedHourlyWeather) => number | null | undefined,
  digits: number,
): number | null {
  const values = hours
    .map((hour) => select(hour))
    .filter((value): value is number => typeof value === "number" && Number.isFinite(value));
  if (values.length === 0) {
    return null;
  }
  const factor = 10 ** digits;
  return Math.round(Math.max(...values) * factor) / factor;
}

function clampScoreValue(value: number): number {
  return Math.round(Math.min(100, Math.max(0, value)));
}

function transparencyGradeFromScoreValue(score: number): string {
  if (score >= 82) {
    return "excellent";
  }
  if (score >= 68) {
    return "good";
  }
  if (score >= 48) {
    return "fair";
  }
  return "poor";
}

function downgradeTransparencyGrade(grade: string, impact: AerosolTransparencyImpact): string {
  const grades = ["excellent", "good", "fair", "poor"];
  const index = grades.indexOf(grade);
  if (index === -1) {
    return grade;
  }
  return grades[Math.min(grades.length - 1, index + aerosolImpactRank(impact))] ?? grade;
}

function strongerCloudFogRisk(
  current: string | undefined,
  impact: AerosolTransparencyImpact,
): string {
  const risks = ["low", "medium", "high"];
  const currentIndex = Math.max(0, risks.indexOf(current ?? "low"));
  const impactIndex = impact === "poor" ? 2 : impact === "suppressed" ? 1 : currentIndex;
  return risks[Math.max(currentIndex, impactIndex)] ?? "low";
}

function buildMissingDataNotes(
  confidenceByField: WeatherConfidenceByField,
  sourceSummaries: readonly WeatherSourceSummary[],
): readonly string[] {
  const notes: string[] = [];
  if (
    confidenceByField.cloudLow < 0.6 ||
    confidenceByField.cloudMid < 0.6 ||
    confidenceByField.cloudHigh < 0.6
  ) {
    notes.push("云层分层数据不足，云海、霞光和星空判断置信度会降低。");
  }
  if (confidenceByField.visibility < 0.6) {
    notes.push("能见度数据不足，通透度和远景拍摄建议需要谨慎参考。");
  }
  if (sourceSummaries.every((summary) => summary.dataMode !== "real")) {
    notes.push("当前未使用真实天气源，结果不能作为正式出行依据。");
  }
  return notes;
}

function buildFusionNotes(input: {
  readonly usableBundles: readonly WeatherDataBundle[];
  readonly conflictFlags: readonly WeatherConflictFlag[];
  readonly confidenceLevel: WeatherConfidenceLevel;
  readonly target: ForecastTarget;
  readonly professionalSourceStatus: string;
}): readonly string[] {
  const notes = [
    `当前目标 ${input.target} 使用 ${targetPriorityFields(input.target).join("、")} 作为重点字段。`,
    input.professionalSourceStatus,
  ];
  if (input.usableBundles.length >= 2) {
    notes.push("多个天气源可用时按字段能力选择主值，不盲目平均。");
  }
  if (input.conflictFlags.length > 0) {
    notes.push("检测到天气源差异，已降低相关字段和目标置信度。");
  }
  notes.push(
    `融合置信度：${
      input.confidenceLevel === "high" ? "高" : input.confidenceLevel === "medium" ? "中" : "低"
    }。`,
  );
  return notes;
}

function buildDataStatus(
  bundles: readonly WeatherDataBundle[],
  confidenceLevel: WeatherConfidenceLevel,
): string {
  if (bundles.length === 0 || bundles.every((bundle) => bundle.dataMode === "unavailable")) {
    return "天气数据：证据不足";
  }
  if (bundles.every((bundle) => bundle.dataMode !== "real")) {
    return "天气数据：演示数据";
  }

  const weatherSource =
    bundles.find((bundle) => bundle.providerCode === "qweather" && bundle.dataMode === "real")
      ?.providerLabelZh ??
    bundles.find((bundle) => bundle.dataMode === "real")?.providerLabelZh ??
    "正式数据源";
  const cloudAuxiliary = bundles.some(
    (bundle) => bundle.providerCode === "open_meteo" && bundle.dataMode === "real",
  )
    ? "；云层分层辅助可用"
    : "";
  const confidenceLabel =
    confidenceLevel === "high" ? "高" : confidenceLevel === "medium" ? "中" : "低";
  return `天气数据：${weatherSource}${cloudAuxiliary}；数据置信度：${confidenceLabel}`;
}

function confidenceLevelFromScore(value: number): WeatherConfidenceLevel {
  if (value >= 0.78) {
    return "high";
  }
  if (value >= 0.55) {
    return "medium";
  }
  return "low";
}

function clampConfidence(value: number): number {
  return Math.round(Math.min(1, Math.max(0, value)) * 100) / 100;
}

function average(values: readonly number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
