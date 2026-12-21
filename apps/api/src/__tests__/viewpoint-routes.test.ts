import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { DatabaseClient } from "@photo-weather/db";
import { adminAuthorizationHeader, createFakeDatabaseClient, testAuthConfig } from "./fake-db.js";
import { buildApiServer } from "../server.js";
const admin = "/admin/viewpoints",
  read = "/maps/viewpoints";
const point = {
  name: "滨湖观景台",
  province: "新疆",
  latitude: 44.494193,
  longitude: 81.133178,
  scene: "lake",
  aliases: "揽胜台",
};
const note = "内部记录-现场核验";
describe("viewpoint review", () => {
  let app: FastifyInstance;
  afterEach(async () => app?.close());
  async function setup() {
    const { client, state } = await createFakeDatabaseClient();
    type Row = Record<string, unknown>;
    let stored: Row | null = null;
    const db = {
      ...client,
      viewpointReview: {
        findMany: async () => (stored ? [stored] : []),
        findUnique: async () => stored,
        findUniqueOrThrow: async () => stored,
        create: async ({ data }: { data: Row }) => {
          stored = { ...data, updatedAt: new Date() };
        },
        updateMany: async ({ data, where }: { data: Row; where: Row }) => {
          if (stored?.revision !== where.revision) return { count: 0 };
          stored = { ...stored, ...data, updatedAt: new Date() };
          return { count: 1 };
        },
      },
      $transaction: async (fn: (tx: DatabaseClient) => Promise<unknown>) => fn(db),
    } as unknown as DatabaseClient;
    app = buildApiServer({
      dbClient: db,
      logger: false,
      authConfig: testAuthConfig,
      env: { ...process.env, NODE_ENV: "development" },
    });
    const write = (revision: number, action: string, extra: object = {}) =>
      app.inject({
        method: "PATCH",
        url: admin,
        headers: adminAuthorizationHeader(),
        payload: { id: "osm:123", point, revision, state: action, confirmed: true, note, ...extra },
      });
    return { write, state };
  }
  it("protects admin data, rejects invalid edits and requires explicit verification", async () => {
    const { write } = await setup();
    expect((await app.inject(admin)).statusCode).toBe(401);
    expect((await app.inject({ method: "PATCH", url: admin, payload: {} })).statusCode).toBe(401);
    for (const extra of [
      { note: "" },
      { confirmed: false },
      { point: { ...point, latitude: 130 } },
      { point: { ...point, scene: "other" } },
      { id: "x" },
      { point: { ...point, province: "未知" } },
    ]) {
      expect((await write(0, "verified", extra)).statusCode).toBe(400);
    }
    expect((await app.inject(read)).json()).toEqual({ verified: [], hidden: [] });
  });
  it("blocks publishing a contradictory region but permits private draft and correction", async () => {
    const { write } = await setup();
    const henan = {
      ...point,
      name: "老君山金顶",
      scene: "mountain",
      latitude: 33.72084,
      longitude: 111.64365,
      province: "海南",
    };
    expect((await write(0, "draft", { point: henan })).statusCode).toBe(200);
    const blocked = await write(1, "verified", { point: henan });
    expect(blocked.statusCode).toBe(400);
    expect(blocked.json().message).toContain("河南");
    expect((await app.inject(read)).json().verified).toEqual([]);
    expect((await write(1, "verified", { point: { ...henan, province: "河南" } })).statusCode).toBe(
      200,
    );
  });
  it("persists overrides with revision control, does not disclose internal notes, hides and restores the source", async () => {
    const { write, state } = await setup();
    expect((await write(0, "draft", { confirmed: false })).statusCode).toBe(200);
    expect((await app.inject(read)).json().verified).toEqual([]);
    expect((await write(0, "verified")).statusCode).toBe(409);
    expect((await write(1, "verified")).json()).toMatchObject({ revision: 2, published: point });
    expect((await write(2, "draft", { point: { ...point, name: "待审核" } })).statusCode).toBe(200);
    const reported = await app.inject(read);
    expect(reported.json()).toEqual({ verified: [{ ...point, id: "osm:123" }], hidden: [] });
    expect(reported.body).not.toContain(note);
    expect(reported.headers["cache-control"]).toBe("no-store");
    const internal = await app.inject({
      method: "GET",
      url: admin,
      headers: adminAuthorizationHeader(),
    });
    expect(internal.json().rows[0].note).toBe(note);
    expect((await write(3, "hidden")).statusCode).toBe(200);
    expect((await app.inject(read)).json()).toEqual({ verified: [], hidden: ["osm:123"] });
    expect((await write(4, "draft")).json().hidden).toBe(true);
    expect((await write(5, "reset")).statusCode).toBe(200);
    expect((await app.inject(read)).json()).toEqual({ verified: [], hidden: [] });
    expect(JSON.stringify(state.auditLogs)).toContain("viewpoints.verified");
  });
  it("adds and withdraws new points without publishing unpublished identifiers", async () => {
    const id = "custom:2b22b808-76a9-4511-9390-240d23c054df";
    const { write } = await setup();
    expect((await write(0, "verified", { id })).statusCode).toBe(200);
    expect((await app.inject(read)).json().verified[0].id).toBe(id);
    expect((await write(1, "reset", { id })).statusCode).toBe(400);
    expect((await write(1, "hidden", { id })).statusCode).toBe(200);
    expect((await app.inject(read)).json()).toEqual({ verified: [], hidden: [] });
  });
});
