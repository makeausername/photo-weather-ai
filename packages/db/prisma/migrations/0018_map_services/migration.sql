CREATE TABLE "map_service_config" (
  "id" INTEGER PRIMARY KEY CHECK ("id" = 1),
  "revision" INTEGER NOT NULL,
  "basemap" TEXT NOT NULL,
  "search" TEXT NOT NULL,
  "browserKey" TEXT,
  "serverKey" TEXT,
  "attribution" TEXT NOT NULL,
  "warning" INTEGER NOT NULL CHECK ("warning" BETWEEN 1 AND 100),
  "quotas" JSONB NOT NULL
);

CREATE TABLE "map_usage_days" (
  "day" TEXT NOT NULL,
  "metric" TEXT NOT NULL,
  "calls" INTEGER NOT NULL DEFAULT 0,
  "failures" INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY ("day", "metric")
);
