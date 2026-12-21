CREATE TABLE "forecast_checks" (
  "point" text NOT NULL,
  "valid" timestamptz(3) NOT NULL,
  "lead" text NOT NULL,
  "issued" timestamptz(3) NOT NULL,
  "province" text NOT NULL,
  "height" text NOT NULL,
  "model" text NOT NULL,
  "source" text NOT NULL,
  "temp" double precision,
  "wind" double precision,
  "cloud" double precision,
  "rain" boolean,
  "observed" timestamptz(3),
  "actualTemp" double precision,
  "actualWind" double precision,
  "actualCloud" double precision,
  "actualRain" boolean,
  PRIMARY KEY ("point", "valid", "lead", "source")
);
CREATE INDEX "forecast_checks_valid_idx" ON "forecast_checks" ("valid");
