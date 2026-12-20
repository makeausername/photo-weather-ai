CREATE TABLE "support_config" (
  "id" INTEGER PRIMARY KEY CHECK ("id" = 1),
  "revision" INTEGER NOT NULL,
  "enabled" BOOLEAN NOT NULL,
  "title" TEXT NOT NULL,
  "thanks" TEXT NOT NULL,
  "placements" TEXT[] NOT NULL,
  "wechat" TEXT,
  "alipay" TEXT,
  CHECK (NOT "enabled" OR (cardinality("placements") > 0 AND ("wechat" IS NOT NULL OR "alipay" IS NOT NULL)))
);

CREATE TABLE "support_days" (
  "day" TEXT NOT NULL,
  "placement" TEXT NOT NULL,
  "views" INTEGER NOT NULL DEFAULT 0,
  "opens" INTEGER NOT NULL DEFAULT 0,
  "wechat_saves" INTEGER NOT NULL DEFAULT 0,
  "alipay_saves" INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY ("day", "placement")
);
