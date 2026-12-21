import { afterEach, describe, it, expect, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { DatabaseClient } from "@photo-weather/db";
import { mapDefaults, supportDate } from "@photo-weather/shared";
import { buildApiServer } from "../server.js";
import { summarizeUsage } from "../map-services.js";
import { adminAuthorizationHeader, createFakeDatabaseClient, testAuthConfig } from "./fake-db.js";

const keys = { browserKey: "test_public_1234567890", serverKey: "test_private_1234567890" };
const tdt = {
  ...keys,
  basemap: "tianditu",
  search: "tianditu",
  attribution: "GS 测试",
  authorizationConfirmed: true,
};
const path = "/admin/map-services";
const search = "/search/places?q=" + encodeURIComponent("山顶");
const reverse = "/search/reverse-geocode?lat=33.5&lng=111.6";
describe("map service controls", () => {
  let app: FastifyInstance;
  afterEach(async () => {
    vi.unstubAllGlobals();
    await app?.close();
  });
  async function fixture() {
    const { client, state } = await createFakeDatabaseClient();
    const provider = state.providers.get("geo:amap");
    Object.assign(provider, {
      enabled: true,
      configJson: { realCallEnabled: true },
      secretJson: { apiKey: "amap_web", jsApiKey: "amap_js", securityJsCode: "amap_secure" },
    });
    let row: Record<string, unknown> | null = null;
    const upsert = vi.fn();
    const db = {
      ...client,
      mapServiceConfig: {
        findUnique: async () => row,
        create: async ({ data }: { data: Record<string, unknown> }) => {
          row = data;
        },
        updateMany: async ({ data }: { data: Record<string, unknown> }) => {
          row = data;
          return { count: 1 };
        },
      },
      mapUsageDay: { upsert, findMany: async () => [] },
      $transaction: async (fn: (tx: DatabaseClient) => Promise<unknown>) => fn(db),
    } as unknown as DatabaseClient;
    app = buildApiServer({
      dbClient: db,
      logger: false,
      authConfig: testAuthConfig,
      env: { ...process.env, NODE_ENV: "development" },
    });
    const save = (changes: object) =>
      app.inject({
        method: "PATCH",
        url: path,
        headers: adminAuthorizationHeader(),
        payload: { ...mapDefaults, ...changes },
      });
    return { save, upsert, state };
  }
  it("keeps legacy defaults, requires authorization, hides secrets and rejects stale writes", async () => {
    const { save, state } = await fixture();
    expect((await app.inject(path)).statusCode).toBe(401);
    expect(
      (await app.inject({ method: "PATCH", url: path, payload: mapDefaults })).statusCode,
    ).toBe(401);
    expect((await app.inject("/maps/config")).json()).toMatchObject({
      provider: "amap",
      amapKey: "amap_js",
      search: "open_meteo",
    });
    expect((await save({ ...tdt, authorizationConfirmed: false })).statusCode).toBe(400);
    expect((await save({ ...tdt, serverKey: keys.browserKey })).statusCode).toBe(400);
    expect((await save({ ...tdt, browserKey: null })).statusCode).toBe(400);
    const saved = await save(tdt);
    expect(saved.statusCode).toBe(200);
    expect(saved.body).not.toContain(keys.serverKey);
    expect(saved.body).not.toContain(keys.browserKey);
    expect(JSON.stringify(state.auditLogs)).not.toContain(keys.serverKey);
    const config = await app.inject("/maps/config");
    expect(config.json()).toMatchObject({ provider: "tianditu", tdtKey: keys.browserKey });
    expect(config.body).not.toContain(keys.serverKey);
    expect(config.body).not.toContain("amap_js");
    expect((await app.inject("/maps/_AMapService/v4/map/styles")).statusCode).toBe(404);
    expect((await save(tdt)).statusCode).toBe(409);
    expect(
      (await save({ revision: 1, basemap: "off", search: "tianditu" })).json().ready.serverKey,
    ).toBe(true);
    expect((await app.inject("/maps/config")).json().provider).toBe("off");
    expect(
      (await save({ revision: 2, basemap: "off", search: "off", serverKey: null })).json().ready
        .serverKey,
    ).toBe(false);
    expect((await app.inject(search)).statusCode).toBe(503);
  });
  it("switches independently without provider cache bleed, meters failures, preserves coordinate order", async () => {
    const { save, upsert } = await fixture();
    const fetcher = vi.fn(async (input: URL) => {
      if (input.host === "restapi.amap.com")
        return Response.json({
          status: "1",
          pois: [{ id: "A", name: "高德位置", location: "111.6,33.5" }],
        });
      if (input.host === "geocoding-api.open-meteo.com") return Response.json({ results: [] });
      if (input.pathname === "/geocoder")
        return Response.json({ status: "0", result: { formatted_address: "测试位置" } });
      return Response.json({
        status: { infocode: 1000 },
        pois: [
          { name: "高地", lonlat: "111.6,33.5" },
          { name: "错误", lonlat: "33.5,111.6" },
        ],
      });
    });
    vi.stubGlobal("fetch", fetcher);
    await app.inject(search);
    await app.inject(search);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect((await save({ ...tdt, basemap: "amap" })).statusCode).toBe(200);
    expect((await app.inject("/maps/config")).json().provider).toBe("amap");
    const out = await app.inject(search);
    expect(out.json().results).toHaveLength(1);
    expect(out.json().results[0]).toMatchObject({
      source: "tianditu",
      latitudeWgs84: 33.5,
      longitudeWgs84: 111.6,
    });
    expect(fetcher.mock.calls[1]![0].searchParams.get("tk")).toBe(keys.serverKey);
    await app.inject(search);
    expect((await app.inject(reverse)).json()).toMatchObject({ available: true, name: "测试位置" });
    await app.inject(reverse);
    expect(fetcher).toHaveBeenCalledTimes(5);
    expect(
      (
        await save({
          revision: 1,
          basemap: "tianditu",
          attribution: "GS 测试",
          search: "amap",
          authorizationConfirmed: true,
        })
      ).statusCode,
    ).toBe(200);
    expect((await app.inject(search)).json().results[0].source).toBe("amap");
    await app.inject(search);
    expect(fetcher).toHaveBeenCalledTimes(7);
    fetcher.mockRejectedValueOnce(Error("secret-key-and-upstream-query"));
    const failure = await app.inject(search);
    expect(failure.statusCode).toBe(503);
    expect(failure.body).not.toContain("secret-key");
    expect(upsert.mock.calls.map(([v]) => v.create.metric)).toEqual([
      "openSearch",
      "tdtSearch",
      "tdtSearch",
      "tdtReverse",
      "tdtReverse",
      "amapSearch",
      "amapSearch",
      "amapSearch",
    ]);
    expect(upsert.mock.calls.at(-1)![0].create.failures).toBe(1);
  });
  it("counts browser reports once and rejects arbitrary counters", async () => {
    const { upsert, save } = await fixture();
    await save(tdt);
    const { ticket } = (await app.inject("/maps/config")).json();
    const send = (calls: number, failures: number) =>
      app.inject({ method: "POST", url: "/maps/usage", payload: { ticket, calls, failures } });
    await send(12, 1);
    await send(12, 1);
    await send(3, 0);
    await send(14, 2);
    await send(9999, 0);
    expect(upsert.mock.calls.map(([v]) => v.create)).toEqual(
      [12, 2].map((calls) => ({
        calls,
        day: supportDate(Date.now()),
        metric: "tdtTiles",
        failures: 1,
      })),
    );
  });
  it("separates browser credentials, reverse and explicit backup requests", async () => {
    const { save, upsert } = await fixture();
    const settings = { ...tdt, basemap: "amap", search: "tdt_browser", fallback: "open_meteo" };
    expect((await save({ ...settings, browserKey: null })).statusCode).toBe(400);
    expect((await save({ ...settings, authorizationConfirmed: false })).statusCode).toBe(400);
    expect((await save({ ...settings, search: "open_meteo" })).statusCode).toBe(400);
    expect((await save(settings)).statusCode).toBe(200);
    const fetcher = vi.fn(async () => Response.json({ results: [] }));
    vi.stubGlobal("fetch", fetcher);
    expect((await app.inject("/maps/lookup?kind=policy")).json()).toEqual({
      provider: "tdt_browser",
      basemap: "amap",
      reverse: "tdt_browser",
      fallback: "open_meteo",
    });
    expect((await app.inject("/maps/lookup?kind=amap")).statusCode).toBe(400);
    for (const kind of ["search", "reverse"]) {
      const plan = await app.inject("/maps/lookup?kind=" + kind);
      expect(plan.json()).toMatchObject({ browserKey: keys.browserKey, provider: "tdt_browser" });
      expect(plan.body).not.toContain(keys.serverKey);
      const failures = Number(kind === "reverse");
      const count = (calls: number) =>
        app.inject({
          method: "POST",
          url: "/maps/usage",
          payload: { ticket: plan.json().ticket, calls, failures },
        });
      expect((await count(2)).json().ok).toBe(false);
      expect((await count(1)).json().ok).toBe(true);
      expect((await count(1)).json().ok).toBe(false);
      expect(upsert).toHaveBeenLastCalledWith(
        expect.objectContaining({
          create: expect.objectContaining({
            metric: kind === "search" ? "browserSearch" : "browserReverse",
            calls: 1,
            failures,
          }),
        }),
      );
    }
    expect((await app.inject(search)).statusCode).toBe(503);
    expect((await app.inject(reverse)).json()).toEqual({ available: false });
    expect(fetcher).not.toHaveBeenCalled();
    expect((await app.inject(search + "&fallback=1")).statusCode).toBe(200);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(
      (
        await save({
          ...settings,
          revision: 1,
          search: "amap",
          reverse: "tdt_browser",
          fallback: "off",
        })
      ).statusCode,
    ).toBe(200);
    expect((await app.inject("/maps/lookup?kind=search")).body).not.toContain(keys.browserKey);
    expect((await app.inject("/maps/lookup?kind=reverse")).json().provider).toBe("tdt_browser");
    expect((await app.inject(search + "&fallback=1")).statusCode).toBe(503);
    expect(fetcher).toHaveBeenCalledOnce();
  });
  it("groups China calendar periods and differentiates warnings and exhausted budgets", () => {
    const conf = {
      ...mapDefaults,
      quotas: { ...mapDefaults.quotas, tdtTiles: { period: "day" as const, limit: 10 } },
    };
    const rows = summarizeUsage(conf, "2026-12-02", [
      { day: "2026-12-01", metric: "amapSearch", calls: 4000, failures: 2 },
      { day: "2026-11-30", metric: "amapSearch", calls: 10000, failures: 20 },
      { day: "2026-12-02", metric: "browserSearch", calls: 2850, failures: 0 },
      { day: "2026-12-02", metric: "tdtTiles", calls: 10, failures: 0 },
    ]);
    expect(rows.find((r) => r.metric === "amapSearch")).toMatchObject({
      used: 4000,
      failures: 2,
      today: 0,
      alert: "warning",
    });
    expect(rows.find((r) => r.metric === "tdtTiles")?.alert).toBe("over");
    expect(rows.find((r) => r.metric === "browserSearch")?.alert).toBe("critical");
    expect(supportDate(Date.parse("2026-12-31T16:00:00Z"))).toBe("2027-01-01");
  });
});
