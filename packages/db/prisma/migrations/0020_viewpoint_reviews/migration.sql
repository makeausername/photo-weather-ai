CREATE TABLE "viewpoint_reviews" (
  "id" TEXT PRIMARY KEY,
  "revision" INTEGER NOT NULL CHECK ("revision" > 0),
  "state" TEXT NOT NULL CHECK ("state" IN ('draft','verified','hidden','reset')),
  "point" JSONB NOT NULL,
  "published" JSONB NOT NULL DEFAULT '{}',
  "hidden" BOOLEAN NOT NULL DEFAULT false,
  "note" TEXT NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL
);
