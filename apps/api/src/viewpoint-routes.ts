import type { FastifyInstance } from "fastify";
import { createAuditLog } from "@photo-weather/db";
import {
  checkViewpointRegion,
  viewpointRegions,
  viewpointScenes,
  type PublicViewpoints,
  type ViewpointReview,
} from "@photo-weather/shared";
import { z } from "zod";
import type { AdminRoutesOptions } from "./admin-routes.js";
import { requirePermission } from "./auth-routes.js";

const text = (size: number) =>
  z
    .string()
    .trim()
    .max(size)
    .regex(/^[^<>\p{Cc}\u202a-\u202e\u2066-\u2069]*$/u);
const pointSchema = z
  .object({
    name: text(80).min(1),
    province: text(12).refine((p) => viewpointRegions.some((r) => r.name === p)),
    latitude: z.number().min(3).max(55),
    longitude: z.number().min(72).max(137),
    aliases: text(200),
    scene: z.enum(
      Object.keys(viewpointScenes) as [
        keyof typeof viewpointScenes,
        ...(keyof typeof viewpointScenes)[],
      ],
    ),
  })
  .strict();
const change = z
  .object({
    id: z
      .string()
      .regex(/^(osm:[1-9]\d{0,15}|custom:[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/),
    revision: z.number().int().min(0).max(2147483646),
    state: z.enum(["draft", "verified", "hidden", "reset"]),
    point: pointSchema,
    note: z
      .string()
      .transform((s) => s.replace(/[\t\r\n]+/g, " "))
      .pipe(text(400)),
    confirmed: z.boolean(),
  })
  .strict();
function publication(value: unknown) {
  const parsed = pointSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
export function registerViewpoints(
  app: FastifyInstance,
  options: Pick<AdminRoutesOptions, "dbClient" | "authConfig">,
) {
  const { dbClient: db, authConfig } = options;
  const unavailable = { message: "机位核验库暂不可用，请检查迁移状态。" };
  app.get("/maps/viewpoints", async (_req, reply) => {
    reply.header("Cache-Control", "no-store");
    if (!db?.viewpointReview) return reply.code(503).send(unavailable);
    const data: PublicViewpoints = { verified: [], hidden: [] };
    const rows = await db.viewpointReview.findMany({
      select: { id: true, published: true, hidden: true },
    });
    for (const r of rows) {
      if (r.hidden) {
        if (r.id.startsWith("osm:")) data.hidden.push(r.id);
        continue;
      }
      const p = publication(r.published);
      if (p) data.verified.push({ ...p, id: r.id });
    }
    return data;
  });
  app.get("/admin/viewpoints", async (req, reply) => {
    if (!(await requirePermission(req, reply, db, authConfig, "providers.manage"))) return reply;
    reply.header("Cache-Control", "no-store");
    if (!db?.viewpointReview) return reply.code(503).send(unavailable);
    const rows = await db.viewpointReview.findMany({ orderBy: { updatedAt: "desc" } });
    return { rows: rows.map((r) => ({ ...r, published: publication(r.published) })) };
  });
  app.patch("/admin/viewpoints", { bodyLimit: 8192 }, async (req, reply) => {
    const auth = await requirePermission(req, reply, db, authConfig, "providers.manage");
    if (!auth) return reply;
    if (!db?.viewpointReview || !db.$transaction) return reply.code(503).send(unavailable);
    const parsed = change.safeParse(req.body);
    if (!parsed.success)
      return reply.code(400).send({ message: "请检查名称、地区、场景和国内 WGS84 坐标。" });
    const { id, revision, state, point, note, confirmed } = parsed.data;
    if (state !== "draft" && (!confirmed || note.length < 4))
      return reply.code(400).send({ message: "请确认操作并填写至少四个字的核验依据或原因。" });
    if (state === "verified") {
      const check = checkViewpointRegion(point);
      if (check.conflict) return reply.code(400).send({ message: check.message });
    }
    if (state === "reset" && (!revision || !id.startsWith("osm:")))
      return reply.code(400).send({ message: "只能恢复已修改的原始点位。" });
    const conflict = () =>
      reply.code(409).send({ message: "此机位已由其他操作更新，请刷新后核对。" });
    try {
      const row = await db.$transaction(async (tx) => {
        if (!tx.viewpointReview) throw Error("missing review storage");
        const old = await tx.viewpointReview.findUnique({ where: { id } });
        if ((old?.revision ?? 0) !== revision) return null;
        const published =
          state === "verified" ? point : state === "draft" ? publication(old?.published) : null;
        const hidden = state === "hidden" || (state === "draft" && !!old?.hidden);
        const data = {
          revision: revision + 1,
          state,
          point,
          published: published ?? {},
          hidden,
          note,
        };
        if (!old) await tx.viewpointReview.create({ data: { id, ...data } });
        else if (!(await tx.viewpointReview.updateMany({ where: { id, revision }, data })).count)
          return null;
        const saved = await tx.viewpointReview.findUniqueOrThrow({ where: { id } });
        await createAuditLog(
          {
            actorUserId: auth.auditActorUserId,
            action: "viewpoints." + state,
            targetType: "system_setting",
            targetId: id,
            beforeJson: old
              ? {
                  state: old.state,
                  revision: old.revision,
                  point: publication(old.point),
                  published: publication(old.published),
                  hidden: old.hidden,
                }
              : undefined,
            afterJson: { ...data, label: point.province + " · " + point.name },
            ipAddress: req.ip,
          },
          { client: tx },
        );
        return {
          id,
          ...data,
          published,
          updatedAt: saved.updatedAt.toISOString(),
        } satisfies ViewpointReview;
      });
      if (!row) return conflict();
      return row;
    } catch (error) {
      if ((error as { code?: string }).code === "P2002") return conflict();
      req.log.error(
        { code: (error as { code?: string }).code },
        "Viewpoint review transaction failed",
      );
      return reply.code(503).send({ message: "未能保存机位与操作日志，请刷新后重试。" });
    }
  });
}
