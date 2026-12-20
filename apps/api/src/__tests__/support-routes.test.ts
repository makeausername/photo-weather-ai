import { afterEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import sharp from "sharp";
import { emptySupport, supportDate } from "@photo-weather/shared";
import type { DatabaseClient } from "@photo-weather/db";
import { buildApiServer } from "../server.js";
import { adminAuthorizationHeader, createFakeDatabaseClient, testAuthConfig } from "./fake-db.js";

describe("voluntary support", () => {
  let app: FastifyInstance;
  afterEach(async () => {
    await app?.close();
  });
  async function fixture() {
    const { client, state } = await createFakeDatabaseClient();
    const findUnique = vi.fn().mockResolvedValue(null),
      findFirst = vi.fn().mockResolvedValue(null),
      create = vi.fn(),
      upsert = vi.fn();
    const db = {
      ...client,
      supportConfig: { findUnique, create, findFirst },
      supportDay: { upsert },
      $transaction: async (fn: (tx: DatabaseClient) => Promise<unknown>) => fn(db),
    } as unknown as DatabaseClient;
    app = buildApiServer({ dbClient: db, authConfig: testAuthConfig, logger: false });
    const save = (changes: object) =>
      app.inject({
        method: "PATCH",
        url: "/admin/support",
        headers: adminAuthorizationHeader(),
        payload: { ...emptySupport, ...changes },
      });
    return { state, save, create, upsert, findFirst, findUnique };
  }
  it("protects admin configuration, changes and statistics", async () => {
    await fixture();
    for (const url of ["/admin/support", "/admin/support/stats"])
      expect((await app.inject(url)).statusCode).toBe(401);
    expect(
      (await app.inject({ url: "/admin/support", method: "PATCH", payload: emptySupport }))
        .statusCode,
    ).toBe(401);
    expect((await app.inject("/support")).json()).toEqual({ info: null });
    expect((await app.inject("/support/codes?revision=1&placement=map")).statusCode).toBe(404);
  });
  it("stays off without images, disallows malformed content and stale edits", async () => {
    const { create, save } = await fixture();
    expect((await save({ enabled: true })).json().enabled).toBe(false);
    expect((await save({ wechat: Buffer.from("<svg/>").toString("base64") })).statusCode).toBe(400);
    expect((await save({ title: "  " })).statusCode).toBe(400);
    expect((await save({ placements: ["sun", "sun"] })).statusCode).toBe(400);
    expect((await save({ revision: 8 })).statusCode).toBe(409);
    expect(create).toHaveBeenCalledTimes(1);
  });
  it("stores re-encoded images without EXIF and only audits non-image fields", async () => {
    const { save, state } = await fixture();
    const data = await sharp({
      create: { width: 240, height: 240, channels: 3, background: "white" },
    })
      .withMetadata()
      .jpeg()
      .toBuffer();
    const result = await save({ wechat: data.toString("base64"), enabled: true });
    expect(result.statusCode).toBe(200);
    const config = result.json();
    expect(config.enabled).toBe(true);
    const stored = await sharp(Buffer.from(config.wechat, "base64")).metadata();
    expect(stored.format).toBe("png");
    expect(stored.exif).toBeUndefined();
    expect(state.auditLogs[0].action).toBe("support.update");
    expect(JSON.stringify(state.auditLogs)).not.toContain(config.wechat);
  });
  it("accepts only selected placements, channels and aggregate events for the live revision", async () => {
    const { findFirst, upsert } = await fixture();
    const event = (changes: object) =>
      app.inject({
        url: "/support/events",
        method: "POST",
        payload: { placement: "stars", action: "opens", revision: 1, ...changes },
      });
    expect((await event({ amount: 9 })).statusCode).toBe(400);
    expect((await event({ action: "paid" })).statusCode).toBe(400);
    await event({ action: "alipaySaves" });
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: 1,
          revision: 1,
          enabled: true,
          placements: { has: "stars" },
          alipay: { not: null },
        },
      }),
    );
    expect(upsert).not.toHaveBeenCalled();
    findFirst.mockResolvedValue({ id: 1 });
    await event({});
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({ update: { opens: { increment: 1 } } }),
    );
  });
  it("uses the Beijing date boundary", () => {
    expect(supportDate(Date.parse("2026-12-31T16:00:00Z"))).toBe("2027-01-01");
    expect(supportDate(Date.parse("2026-12-31T15:59:59Z"))).toBe("2026-12-31");
  });
});
