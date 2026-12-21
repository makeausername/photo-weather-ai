import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { DatabaseClient } from "@photo-weather/db";
import {
  mapDefaults,
  mapMetrics,
  mapServiceSchema,
  supportDate,
  type MapMetric,
  type MapReport,
  type MapSettings,
} from "@photo-weather/shared";
import { z } from "zod";
export async function mapSettings(db?: DatabaseClient) {
  const row = await db?.mapServiceConfig?.findUnique({ where: { id: 1 } });
  if (!row) return { ...mapDefaults, browserKey: null, serverKey: null };
  return { ...mapServiceSchema.parse(row), browserKey: row.browserKey, serverKey: row.serverKey };
}

export async function recordUsage(
  db: DatabaseClient | undefined,
  metric: MapMetric,
  calls: number,
  failures: number,
) {
  if (!db?.mapUsageDay || !calls) return;
  const day = supportDate(Date.now());
  try {
    await db.mapUsageDay.upsert({
      where: { day_metric: { day, metric } },
      create: { day, metric, calls, failures },
      update: { calls: { increment: calls }, failures: { increment: failures } },
    });
  } catch {
    // A reporting outage must not break a location lookup or disclose its coordinates.
    console.warn("Map usage counter unavailable", metric);
  }
}

export function summarizeUsage(
  config: MapSettings,
  today: string,
  rows: readonly { day: string; metric: string; calls: number; failures: number }[],
): MapReport["usage"] {
  return mapMetrics.map((metric) => {
    const { period, limit } = config.quotas[metric];
    const all = rows.filter(
      (r) => r.metric === metric && r.day.startsWith(today.slice(0, 7)) && r.day <= today,
    );
    const daily = all.find((r) => r.day === today)?.calls ?? 0;
    const month = all.reduce((sum, r) => sum + r.calls, 0);
    const failures = all.reduce((sum, r) => sum + r.failures, 0);
    const used = period === "day" ? daily : month;
    return {
      metric,
      today: daily,
      month,
      failures,
      used,
      alert: !limit
        ? "ok"
        : used >= limit
          ? "over"
          : used * 100 >= limit * 95
            ? "critical"
            : used * 100 >= limit * config.warning
              ? "warning"
              : "ok",
    };
  });
}

// Browser-direct traffic is estimated. A short-lived per-map ticket limits replay,
// binds the provider, and lets multiple flushes arrive out of order.
export function mapTelemetry(app: FastifyInstance, db?: DatabaseClient) {
  type BrowserMetric = "amapMap" | "tdtTiles" | "browserSearch" | "browserReverse";
  const tickets = new Map<
    string,
    { metric: BrowserMetric; calls: number; failures: number; expires: number }
  >();
  const schema = z
    .object({
      ticket: z.string().uuid(),
      calls: z.number().int().min(1).max(100000),
      failures: z.number().int().min(0),
    })
    .strict();
  app.post("/maps/usage", { bodyLimit: 256 }, async (req, reply) => {
    const event = schema.safeParse(req.body);
    if (!event.success) return reply.code(400).send({ message: "无效计数" });
    const { ticket, calls, failures } = event.data;
    const session = tickets.get(ticket);
    if (
      !session ||
      session.expires < Date.now() ||
      calls <= session.calls ||
      failures < session.failures ||
      failures - session.failures > calls - session.calls ||
      calls - session.calls > 512 ||
      (session.metric !== "tdtTiles" && calls !== 1)
    )
      return { ok: false };
    const delta = calls - session.calls,
      errors = failures - session.failures;
    session.calls = calls;
    session.failures = failures;
    if (session.metric !== "tdtTiles") tickets.delete(ticket);
    await recordUsage(db, session.metric, delta, errors);
    return { ok: true };
  });
  return (metric: BrowserMetric) => {
    if (!db?.mapUsageDay) return undefined;
    const ticket = randomUUID();
    if (tickets.size >= 4096) tickets.delete(tickets.keys().next().value!);
    tickets.set(ticket, { metric, calls: 0, failures: 0, expires: Date.now() + 6 * 3600000 });
    return ticket;
  };
}
