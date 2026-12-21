ALTER TABLE "map_service_config"
  ADD COLUMN "reverse" TEXT NOT NULL DEFAULT 'follow',
  ADD COLUMN "fallback" TEXT NOT NULL DEFAULT 'off';
UPDATE "map_service_config"
SET "quotas" = '{"browserSearch":{"period":"day","limit":3000},"browserReverse":{"period":"day","limit":7000}}'::jsonb || "quotas";
