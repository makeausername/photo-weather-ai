import { it, expect } from "vitest";
import { createOperationHistory } from "../admin-operations.js";
it("retains a bounded week of final responses and separates delayed, failed and stale traffic", () => {
  const history = createOperationHistory(),
    hour = 3600000;
  const hit = (time: number, status: number) =>
    history.record("POST /forecast/calculate", status, 42, status === 200, false, time);
  for (let i = 0; i < 170; i++) hit(i * hour, 200);
  hit(169 * hour + 1, 202);
  hit(169 * hour + 2, 503);
  history.record("POST /forecast/calculate", 200, 13, false, true, 169 * hour + 3);
  history.record("GET /admin/settings", 200, 10, false, false, 169 * hour);
  const rows = history.read(169 * hour + 4);
  expect(rows.forecast).toHaveLength(168);
  expect(rows.forecast.at(-1)).toMatchObject({
    requests: 3,
    failures: 1,
    cached: 1,
    stale: 1,
    totalMs: 97,
    lastMs: 13,
  });
  expect(rows.places).toEqual([]);
  expect(history.read(338 * hour).forecast).toEqual([]);
});
