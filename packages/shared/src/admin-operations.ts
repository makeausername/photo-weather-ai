export type AdminService = "forecast" | "terrain" | "places" | "reverse";
export type HourSample = {
  hour: number;
  requests: number;
  failures: number;
  cached: number;
  stale: number;
  totalMs: number;
  lastMs: number;
  lastStatus: number;
  lastAt: number;
};
export type AdminOperations = {
  startedAt: number;
  sampledAt: number;
  publicElevation: boolean;
  services: Record<AdminService, HourSample[]>;
  resources: {
    cpuPercent: number | null;
    memory: { total: number; used: number };
    disk: { total: number; used: number } | null;
  };
};
