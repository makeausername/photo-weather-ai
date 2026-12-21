import { resolveRegion } from "./point-region.js";
import type { FastifyInstance } from "fastify";
import {
  getRuntimeProviderConfig,
  type DatabaseClient,
  type ProviderConfigRecord,
} from "@photo-weather/db";
import { mapSettings, mapTelemetry } from "./map-services.js";
import { reverseService } from "@photo-weather/shared";
import { proxyAmap } from "./amap-map-proxy.js";
import {
  loadColumns,
  loadMountain,
  loadValleyColumns,
  usePublicElevation,
} from "./mountain-profile.js";
import { AstroServiceClient, resolveAstroServiceConfig } from "./astro-service-client.js";
import { usableRegion } from "./terrain-region.js";
import { z } from "zod";
import { createFieldLoader } from "./map-field.js";
import { readRuntimeOpenMeteoConfig } from "./weather-provider.js";

type Options = { env?: NodeJS.ProcessEnv; dbClient?: DatabaseClient };
function stringValue(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}
export function mapCredentials(provider: ProviderConfigRecord | null, env: NodeJS.ProcessEnv) {
  const secret: Record<string, unknown> =
    provider?.secretJson &&
    typeof provider.secretJson === "object" &&
    !Array.isArray(provider.secretJson)
      ? (provider.secretJson as Record<string, unknown>)
      : {};
  const config = provider?.configJson as Record<string, unknown> | null;
  const real = config?.realCallEnabled;
  const enabled =
    (provider?.enabled ?? true) &&
    (real === true || real === "true" || (real === undefined && env.ENABLE_REAL_AMAP === "true"));
  return {
    AMAP_JS_API_KEY: enabled
      ? stringValue(secret.jsApiKey) ||
        stringValue(secret.webJsKey) ||
        stringValue(env.AMAP_JS_API_KEY)
      : "",
    AMAP_SECURITY_JS_CODE: enabled
      ? stringValue(secret.securityJsCode) || stringValue(env.AMAP_SECURITY_JS_CODE)
      : "",
  };
}
export async function credentials(options: Options) {
  const env = options.env ?? process.env;
  let provider: ProviderConfigRecord | null = null;
  if (options.dbClient || env.DATABASE_ENABLED !== "false") {
    try {
      provider = await getRuntimeProviderConfig("geo", "amap", { client: options.dbClient });
    } catch {
      /* Environment-only local preview remains available without the old database. */
    }
  }
  return mapCredentials(provider, env);
}
export function publicMapConfig(keys: ReturnType<typeof mapCredentials>, env: NodeJS.ProcessEnv) {
  const ready = Boolean(keys.AMAP_JS_API_KEY && keys.AMAP_SECURITY_JS_CODE);
  // The keyless basemap is only for local development.
  const preview = !ready && env.NODE_ENV === "development" && env.LOCAL_MAP_PREVIEW === "true";
  return {
    provider: preview ? "osm" : "amap",
    amapKey: ready ? keys.AMAP_JS_API_KEY : null,
    amapServiceHost: "/api/service/maps/_AMapService",
    tileUrl: preview ? "https://tile.openstreetmap.org/{z}/{x}/{y}.png" : "",
    tileAttribution: "© OpenStreetMap contributors",
    tileAttributionUrl: "https://www.openstreetmap.org/copyright",
  };
}
export function registerMapRoutes(app: FastifyInstance, options: Options = {}) {
  const pointSchema = z
    .object({
      latitude: z.number().finite().min(-85).max(85),
      longitude: z.number().finite().min(-180).max(180),
    })
    .strict();
  const loadField = createFieldLoader();
  app.post("/maps/weather-field", { bodyLimit: 1024 }, async (request, reply) => {
    reply.header("Cache-Control", "private, no-store");
    const point = pointSchema.safeParse(request.body);
    if (!point.success) return reply.code(400).send({ message: "坐标超出采样范围" });
    try {
      const config = await readRuntimeOpenMeteoConfig(options);
      if (!config.enabled || !config.realCallEnabled)
        return reply.code(503).send({ message: "区域图层需要启用 Open-Meteo 真实调用。" });
      return await loadField(point.data, config);
    } catch {
      return reply.code(503).send({ message: "区域气象采样暂不可用，机位预报仍可单独查看。" });
    }
  });
  app.post("/maps/profile", async (request, reply) => {
    const verify = (request.query as { mode?: string }).mode === "verify";
    const point = pointSchema.safeParse(request.body);
    reply.header("Cache-Control", "private, no-store");
    if (!point.success) return reply.code(400).send({ message: "坐标超出采样范围" });
    const env = options.env ?? process.env;
    const config = resolveAstroServiceConfig(env);
    if ((config.terrainEnabled || config.enabled) && config.configuredUrl) {
      const client = new AstroServiceClient({
        baseUrl: config.resolvedUrl,
        timeoutMs: config.timeoutMs,
      });
      const region = await client
        .queryTerrainRegion({
          latitudeWgs84: point.data.latitude,
          longitudeWgs84: point.data.longitude,
        })
        .catch(() => null);
      if (region?.landscape && usableRegion(region)) {
        const {
          grid,
          profile,
          bounds,
          valley,
          horizon,
          valleyBearing,
          ridgeBearing,
          relief10km,
          relief20km,
          nearRelief,
        } = region.landscape;
        // A broad zero-height patch adjacent to sea level is only a shoreline hint.
        // No arbitrary inland low point should be called a beach.
        const seaLevelPatch =
          region.elevationMeters != null &&
          Math.abs(region.elevationMeters) <= 30 &&
          grid?.length === 10201 &&
          grid.filter((h) => h === 0).length >= grid.length * 0.12;
        if (verify)
          return {
            pointRegion: resolveRegion(point.data),
            dataset: region.datasetVersion,
            ...(seaLevelPatch ? { seaLevelPatch: true } : {}),
            elevation: region.elevationMeters,
            low: region.minElevation5km,
            high: region.maxElevation5km,
            nearRelief,
            ridgeBearing,
            rays: horizon.filter((v) => v !== null).length,
          };
        const columns =
          env.NODE_ENV !== "test" && env.OPEN_METEO_ENABLED === "true"
            ? await loadValleyColumns(valley).catch(() => [])
            : [];
        return {
          grid,
          profile,
          bounds,
          columns,
          local: {
            datasetVersion: region.datasetVersion,
            low: region.minElevation5km,
            high: region.maxElevation5km,
            seaLevelPatch,
            elevationMeters: region.elevationMeters,
            valleyBearing,
            ridgeBearing,
            relief10km,
            relief20km,
            nearRelief,
            horizon,
            validRays: horizon.filter((v) => v !== null).length,
            validSamples: region.validSampleCount,
            valleyDistance: valley.distance,
          },
        };
      }
    }
    if (verify || !usePublicElevation(env))
      return reply.code(503).send({ message: "地形数据不足或服务未开启" });
    try {
      const terrain = await loadMountain(point.data);
      const columns = await loadColumns(point.data).catch(() => []);
      return { profile: terrain.profile, grid: terrain.grid, bounds: terrain.bounds, columns };
    } catch {
      return reply.code(503).send({ message: "地形采样暂不可用" });
    }
  });
  const ticketFor = mapTelemetry(app, options.dbClient);
  // Resolve each lookup before sending any text or coordinates to a provider.
  app.get("/maps/lookup", async (request, reply) => {
    reply.header("Cache-Control", "private, no-store");
    const kind = z
      .object({ kind: z.enum(["search", "reverse", "fallback", "policy"]) })
      .strict()
      .safeParse(request.query);
    if (!kind.success) return reply.code(400).send({ message: "查询类型错误" });
    const config = await mapSettings(options.dbClient);
    if (kind.data.kind === "policy")
      return {
        provider: config.search,
        basemap: config.basemap,
        fallback: config.fallback,
        reverse: reverseService(config),
      };
    const provider = kind.data.kind === "reverse" ? reverseService(config) : config[kind.data.kind];
    const browser = provider === "tdt_browser";
    return {
      provider,
      fallback: config.fallback,
      revision: config.revision,
      ...(browser && config.browserKey
        ? {
            browserKey: config.browserKey,
            ticket: ticketFor(kind.data.kind === "reverse" ? "browserReverse" : "browserSearch"),
          }
        : {}),
    };
  });
  app.get("/maps/config", async (_request, reply) => {
    reply.header("Cache-Control", "no-store");
    const settings = await mapSettings(options.dbClient);
    const lookup = {
      search: settings.search,
      reverse: reverseService(settings),
      fallback: settings.fallback,
    };
    if (settings.basemap === "off") return { provider: "off", ...lookup };
    if (settings.basemap === "tianditu") {
      if (!settings.browserKey || !settings.attribution) return { provider: "off", ...lookup };
      return {
        provider: "tianditu",
        ...lookup,
        ticket: ticketFor("tdtTiles"),
        tdtKey: settings.browserKey,
        tileAttribution: "© 天地图 · " + settings.attribution,
        tileAttributionUrl: "https://www.tianditu.gov.cn/",
      };
    }
    const config = publicMapConfig(await credentials(options), options.env ?? process.env);
    return {
      ...config,
      ...lookup,
      ticket: config.amapKey ? ticketFor("amapMap") : undefined,
    };
  });
  app.get<{ Params: { "*": string } }>("/maps/_AMapService/*", async (request, reply) => {
    // Interactive POI requests must use the selected search service, never the JS key.
    if (
      request.params["*"] !== "v4/map/styles" ||
      (await mapSettings(options.dbClient)).basemap !== "amap"
    )
      return reply.code(404).send({ message: "地图接口未开放" });
    const result = await proxyAmap(
      new Request(`http://localhost${request.url}`),
      request.params["*"].split("/"),
      await credentials(options),
    );
    reply.code(result.status);
    result.headers.forEach((value, key) => reply.header(key, value));
    return reply.send(Buffer.from(await result.arrayBuffer()));
  });
}
