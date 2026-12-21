import type { FastifyInstance } from "fastify";
import { dimensions, verificationReport } from "./forecast-checks.js";
import { mapSettings, summarizeUsage } from "./map-services.js";
import { createAuditLog } from "@photo-weather/db";
import {
  mapServiceSchema,
  supportDate,
  requiresApproval,
  reverseService,
  type MapReport,
} from "@photo-weather/shared";
import { z } from "zod";
import type { AdminRoutesOptions } from "./admin-routes.js";
import { requirePermission } from "./auth-routes.js";
import { readRuntimeAmapConfig } from "./geo-provider.js";
import { credentials } from "./map-routes.js";

const key = z
  .string()
  .trim()
  .regex(/^[a-zA-Z0-9_-]{16,128}$/)
  .nullable()
  .optional();
const patch = mapServiceSchema
  .extend({ browserKey: key, serverKey: key, authorizationConfirmed: z.boolean().optional() })
  .strict();
type Options = Pick<AdminRoutesOptions, "dbClient" | "authConfig" | "env">;
async function readiness(options: Options) {
  const [map, api] = await Promise.all([credentials(options), readRuntimeAmapConfig(options)]);
  return {
    amapMap: Boolean(map.AMAP_JS_API_KEY && map.AMAP_SECURITY_JS_CODE),
    amapSearch: Boolean(api.providerEnabled && api.realModeEnabled && api.apiKey),
  };
}
export function registerMapAdmin(app: FastifyInstance, options: Options) {
  const { dbClient: db, authConfig } = options;
  const report = async (): Promise<MapReport> => {
    const { browserKey, serverKey, ...config } = await mapSettings(db);
    const today = supportDate(Date.now());
    const rows = await db!.mapUsageDay!.findMany({
      where: { day: { gte: today.slice(0, 7) + "-01", lte: today } },
    });
    return {
      config,
      today,
      ready: { ...(await readiness(options)), browserKey: !!browserKey, serverKey: !!serverKey },
      usage: summarizeUsage(config, today, rows),
    };
  };
  app.get("/admin/forecast-checks", async (req, reply) => {
    if (!(await requirePermission(req, reply, db, authConfig, "providers.manage"))) return reply;
    if (!db) return reply.code(503).send({ message: "数据库尚未就绪" });
    const params = z.object({ by: z.enum(dimensions).default("lead") }).safeParse(req.query);
    if (!params.success) return reply.code(400).send({ message: "无效统计分组" });
    reply.header("Cache-Control", "no-store");
    return verificationReport(params.data.by, options.env ?? process.env);
  });
  app.get("/admin/map-services", async (req, reply) => {
    if (!(await requirePermission(req, reply, db, authConfig, "providers.manage"))) return reply;
    if (!db?.mapServiceConfig || !db.mapUsageDay)
      return reply.code(503).send({ message: "地图配置库尚未就绪。" });
    return report();
  });
  app.patch("/admin/map-services", { bodyLimit: 8192 }, async (req, reply) => {
    const auth = await requirePermission(req, reply, db, authConfig, "providers.manage");
    if (!auth) return reply;
    if (!db?.mapServiceConfig || !db.mapUsageDay || !db.$transaction)
      return reply.code(503).send({ message: "地图配置库尚未就绪。" });
    const parsed = patch.safeParse(req.body);
    const bad = (message: string) => reply.code(400).send({ message });
    if (!parsed.success) return bad("请检查密钥格式、署名与额度设置。");
    const { revision, browserKey, serverKey, authorizationConfirmed, ...settings } = parsed.data;
    const old = await mapSettings(db);
    const conflict = () => reply.code(409).send({ message: "配置已被修改，请刷新后重试。" });
    if (old.revision !== revision) return conflict();
    const next = {
      ...settings,
      revision: revision + 1,
      browserKey: browserKey === undefined ? old.browserKey : browserKey,
      serverKey: serverKey === undefined ? old.serverKey : serverKey,
    };
    if (next.browserKey && next.browserKey === next.serverKey)
      return bad("浏览器端和服务端需要使用不同的天地图密钥。");
    if (next.basemap === "tianditu" && (!next.browserKey || !next.attribution))
      return bad("请填写天地图浏览器端密钥和对应的审图号。");
    const services = [next.search, reverseService(next), next.fallback];
    if (services.includes("tianditu") && !next.serverKey) return bad("请填写天地图服务端密钥。");
    if (services.includes("tdt_browser") && !next.browserKey)
      return bad("请填写天地图浏览器端密钥。");
    if (next.fallback !== "off" && (next.search === "off" || next.search === next.fallback))
      return bad("备用搜索需与主搜索不同，且主搜索已开启。");
    const ready = await readiness(options);
    if (next.basemap === "amap" && !ready.amapMap && old.basemap !== next.basemap)
      return bad("请先在下方启用高德并配置 JS Key 和安全密钥。");
    if (
      services.includes("amap") &&
      !ready.amapSearch &&
      (old.search !== next.search || old.reverse !== next.reverse || old.fallback !== next.fallback)
    )
      return bad("请先启用高德并配置 Web 服务密钥。");
    if (requiresApproval(old, next) && !authorizationConfirmed)
      return bad("切换前请确认已核实使用授权与地图展示要求。");
    try {
      const ok = await db.$transaction(async (tx) => {
        if (!tx.mapServiceConfig) throw Error("Map storage unavailable");
        if (!revision) await tx.mapServiceConfig.create({ data: { id: 1, ...next } });
        else if (
          !(await tx.mapServiceConfig.updateMany({ where: { id: 1, revision }, data: next })).count
        )
          return false;
        await createAuditLog(
          {
            actorUserId: auth.auditActorUserId,
            action: "maps.update",
            targetType: "system_setting",
            targetId: "maps",
            beforeJson: {
              basemap: old.basemap,
              search: old.search,
              reverse: old.reverse,
              fallback: old.fallback,
              revision,
            },
            afterJson: {
              basemap: next.basemap,
              search: next.search,
              reverse: next.reverse,
              fallback: next.fallback,
              warning: next.warning,
              quotas: next.quotas,
              revision: next.revision,
              authorizationConfirmed: !!authorizationConfirmed,
              browserKeyChanged: browserKey !== undefined,
              serverKeyChanged: serverKey !== undefined,
            },
            ipAddress: req.ip,
          },
          { client: tx },
        );
        return true;
      });
      if (!ok) return conflict();
    } catch (error) {
      if ((error as { code?: string }).code === "P2002") return conflict();
      return reply.code(503).send({ message: "地图设置保存失败，请稍后重试。" });
    }
    return report();
  });
}
