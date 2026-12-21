import { statfs } from "node:fs/promises";
import { cpus, freemem, totalmem } from "node:os";
import type { FastifyInstance } from "fastify";
import type { AdminService, HourSample, AdminOperations } from "@photo-weather/shared";
import type { AdminRoutesOptions } from "./admin-routes.js";
import { requirePermission } from "./auth-routes.js";
import { usePublicElevation } from "./mountain-profile.js";

const routes = new Map<string, AdminService>([
  ["POST /forecast/calculate", "forecast"],
  ["POST /maps/weather-field", "forecast"],
  ["POST /maps/profile", "terrain"],
  ["GET /search/places", "places"],
  ["GET /search/reverse-geocode", "reverse"],
]);
const hourMs = 3600000;
// Only aggregate completed exchanges. Never retain query strings, bodies or identities.
export function createOperationHistory() {
  const services: AdminOperations["services"] = {
    forecast: [],
    terrain: [],
    places: [],
    reverse: [],
  };
  const trim = (rows: HourSample[], hour: number) => {
    while (rows.length && rows[0]!.hour <= hour - 168 * hourMs) rows.shift();
  };
  return {
    record(
      route: string,
      status: number,
      elapsed: number,
      cached: boolean,
      stale: boolean,
      now: number,
    ) {
      const service = routes.get(route);
      if (!service || status === 202) return;
      const hour = Math.floor(now / hourMs) * hourMs;
      const rows = services[service];
      trim(rows, hour);
      let row = rows.find((r) => r.hour === hour);
      if (!row) {
        row = {
          hour,
          requests: 0,
          failures: 0,
          cached: 0,
          stale: 0,
          totalMs: 0,
          lastMs: 0,
          lastStatus: 0,
          lastAt: 0,
        };
        rows.push(row);
        if (rows.length > 168) rows.shift();
      }
      row.requests++;
      row.failures += Number(status < 200 || status >= 300);
      row.cached += Number(cached);
      row.stale += Number(stale);
      row.lastAt = now;
      row.lastStatus = status;
      row.lastMs = Math.round(elapsed);
      row.totalMs += row.lastMs;
    },
    read(now: number) {
      for (const rows of Object.values(services)) trim(rows, Math.floor(now / hourMs) * hourMs);
      return services;
    },
  };
}
function cpuTimes() {
  let idle = 0,
    total = 0;
  for (const cpu of cpus()) {
    idle += cpu.times.idle;
    total += Object.values(cpu.times).reduce((sum, n) => sum + n, 0);
  }
  return { idle, total };
}
export function registerOperations(
  app: FastifyInstance,
  { dbClient, authConfig, env }: AdminRoutesOptions,
) {
  const startedAt = Date.now(),
    history = createOperationHistory();
  let previous = cpuTimes();
  app.addHook("onResponse", async (request, reply) => {
    history.record(
      request.method + " " + request.routeOptions.url,
      reply.statusCode,
      reply.elapsedTime,
      reply.getHeader("x-forecast-cache") === "hit",
      reply.getHeader("x-forecast-stale") === "1",
      Date.now(),
    );
  });
  app.get("/admin/operations", async (request, reply) => {
    reply.header("Cache-Control", "private, no-store");
    if (!(await requirePermission(request, reply, dbClient, authConfig, "admin.manage")))
      return reply;
    const fs = await statfs(process.cwd()).catch(() => null);
    const cpu = cpuTimes(),
      delta = cpu.total - previous.total;
    const busy = delta > 0 ? Math.round(100 * (1 - (cpu.idle - previous.idle) / delta)) : null;
    previous = cpu;
    const total = totalmem(),
      sampledAt = Date.now();
    return {
      startedAt,
      sampledAt,
      publicElevation: usePublicElevation(env ?? process.env),
      services: history.read(sampledAt),
      resources: {
        cpuPercent: busy !== null && busy >= 0 && busy <= 100 ? busy : null,
        memory: { total, used: total - freemem() },
        disk:
          fs && fs.blocks > 0
            ? { total: fs.blocks * fs.bsize, used: (fs.blocks - fs.bfree) * fs.bsize }
            : null,
      },
    } satisfies AdminOperations;
  });
}
