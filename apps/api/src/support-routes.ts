import type { FastifyInstance } from "fastify";
import sharp from "sharp";
import { z } from "zod";
import { createAuditLog } from "@photo-weather/db";
import {
  emptySupport,
  supportInfoSchema,
  supportPlacements,
  supportActions,
  supportDate,
  type SupportConfig,
} from "@photo-weather/shared";
import type { AdminRoutesOptions } from "./admin-routes.js";
import { requirePermission } from "./auth-routes.js";

const upload = z.string().min(1).max(480000).nullable().optional();
const patchSchema = supportInfoSchema.extend({ wechat: upload, alipay: upload }).strict();
const eventSchema = z
  .object({
    revision: z.number().int().positive(),
    placement: z.enum(supportPlacements),
    action: z.enum(supportActions),
  })
  .strict();
const publicFields = {
  revision: true,
  enabled: true,
  placements: true,
  title: true,
  thanks: true,
} as const;
const pngHeader = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
async function normalize(input: string | undefined | null) {
  if (input == null) return input;
  const raw = Buffer.from(input, "base64");
  if (
    raw.toString("base64") !== input ||
    (!raw.subarray(0, 8).equals(pngHeader) &&
      !raw.subarray(0, 3).equals(Buffer.from([255, 216, 255])))
  )
    throw Error("format");
  const image = sharp(raw, { limitInputPixels: 4096 * 4096, failOn: "warning" });
  const { format, width, height, pages } = await image.metadata();
  if (
    !["jpeg", "png"].includes(format) ||
    !width ||
    !height ||
    Math.min(width, height) < 128 ||
    (pages ?? 1) > 1
  )
    throw Error("format");
  // Re-encode rather than storing arbitrary user bytes, EXIF or embedded profiles.
  const resized = await image
    .rotate()
    .resize({ width: 1024, height: 1024, fit: "inside", withoutEnlargement: true })
    .flatten({ background: "#fff" })
    .png({ palette: true, colours: 128, dither: 0 })
    .toBuffer();
  if (resized.length > 512 * 1024) throw Error("size");
  return resized.toString("base64");
}
function summary(config: SupportConfig) {
  return {
    revision: config.revision,
    enabled: config.enabled,
    placements: config.placements,
    hasWechat: !!config.wechat,
    hasAlipay: !!config.alipay,
  };
}
export function registerSupportRoutes(
  app: FastifyInstance,
  { dbClient: db, authConfig }: Pick<AdminRoutesOptions, "dbClient" | "authConfig">,
) {
  const configs = db?.supportConfig,
    days = db?.supportDay;
  app.get("/support", async () => {
    const info = await configs?.findUnique({ where: { id: 1 }, select: publicFields });
    return { info: info?.enabled ? info : null };
  });
  app.get("/support/codes", async (req, reply) => {
    const query = z
      .object({
        revision: z.coerce.number().int().positive(),
        placement: z.enum(supportPlacements),
      })
      .strict()
      .safeParse(req.query);
    if (!query.success) return reply.code(400).send({ message: "入口无效" });
    const { revision, placement } = query.data;
    const codes = await configs?.findFirst({
      where: { id: 1, enabled: true, revision, placements: { has: placement } },
      select: { wechat: true, alipay: true },
    });
    if (!codes) return reply.code(404).send({ message: "收款码已更新或停用。" });
    return codes;
  });
  app.post("/support/events", { bodyLimit: 1024 }, async (req, reply) => {
    const parsed = eventSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ message: "无效事件" });
    const { placement, action, revision } = parsed.data;
    const channel =
      action === "wechatSaves"
        ? { wechat: { not: null } }
        : action === "alipaySaves"
          ? { alipay: { not: null } }
          : {};
    const active = await configs?.findFirst({
      where: { id: 1, enabled: true, revision, placements: { has: placement }, ...channel },
      select: { id: true },
    });
    if (active && days) {
      const day = supportDate(Date.now());
      await days.upsert({
        where: { day_placement: { day, placement } },
        create: { day, placement, [action]: 1 },
        update: { [action]: { increment: 1 } },
      });
    }
    return { ok: true };
  });
  app.get("/admin/support", async (req, reply) => {
    if (!(await requirePermission(req, reply, db, authConfig, "settings.manage"))) return reply;
    if (!configs) return reply.code(503).send({ message: "未连接支持配置数据库。" });
    const config = await configs.findUnique({
      where: { id: 1 },
      select: { ...publicFields, wechat: true, alipay: true },
    });
    return config ?? emptySupport;
  });
  app.get("/admin/support/stats", async (req, reply) => {
    if (!(await requirePermission(req, reply, db, authConfig, "settings.manage"))) return reply;
    if (!days) return reply.code(503).send({ message: "统计暂不可用。" });
    const time = Date.now(),
      today = supportDate(time);
    return {
      today,
      rows: await days.findMany({
        where: { day: { gte: supportDate(time, 29), lte: today } },
        orderBy: { day: "desc" },
      }),
    };
  });
  app.patch("/admin/support", async (req, reply) => {
    const auth = await requirePermission(req, reply, db, authConfig, "settings.manage");
    if (!auth) return reply;
    if (!db?.$transaction || !configs)
      return reply.code(503).send({ message: "未连接支持配置数据库。" });
    const parsed = patchSchema.safeParse(req.body);
    if (!parsed.success)
      return reply.code(400).send({ message: "请检查文案长度、图片大小和展示位置。" });
    const { revision, wechat, alipay, ...info } = parsed.data;
    const old = (await configs.findUnique({ where: { id: 1 } })) ?? emptySupport;
    const conflict = () => reply.code(409).send({ message: "设置已被更新，请刷新页面后重试。" });
    if (old.revision !== revision) return conflict();
    let images;
    try {
      images = {
        wechat: wechat === undefined ? old.wechat : await normalize(wechat),
        alipay: alipay === undefined ? old.alipay : await normalize(alipay),
      };
    } catch {
      return reply
        .code(400)
        .send({ message: "图片无效。请使用清晰的 PNG 或 JPG 收款码，最短边至少 128 像素。" });
    }
    const enabled = info.enabled && !!(images.wechat || images.alipay);
    if (enabled && !info.placements.length)
      return reply.code(400).send({ message: "请至少选择一个展示位置。" });
    const next = { ...info, ...images, enabled, revision: revision + 1 };
    try {
      const updated = await db.$transaction(async (tx) => {
        if (!tx.supportConfig) throw Error("support storage unavailable");
        if (!revision) await tx.supportConfig.create({ data: { id: 1, ...next } });
        else if (
          !(await tx.supportConfig.updateMany({ where: { id: 1, revision }, data: next })).count
        )
          return false;
        await createAuditLog(
          {
            actorUserId: auth.auditActorUserId,
            action: "support.update",
            targetType: "system_setting",
            targetId: "site.support",
            beforeJson: summary({
              ...old,
              placements: supportInfoSchema.shape.placements.parse(old.placements),
            }),
            afterJson: {
              ...summary(next),
              wechatChanged: wechat !== undefined,
              alipayChanged: alipay !== undefined,
            },
            ipAddress: req.ip,
          },
          { client: tx },
        );
        return true;
      });
      if (!updated) return conflict();
    } catch (err) {
      if ((err as { code?: string }).code === "P2002") return conflict();
      throw err;
    }
    return next;
  });
}
