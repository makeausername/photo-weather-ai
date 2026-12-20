import { describe, it, expect, vi } from "vitest";
import {
  TerrainElevationService,
  buildSpotTerrainProfile,
  OpenMeteoElevationProvider,
  type TerrainAnalysisInput,
} from "../index.js";

const point = (
  latitude: number,
  longitude: number,
  locationName = "无名机位",
): TerrainAnalysisInput => ({ coordinate: { latitude, longitude, system: "wgs84" }, locationName });
const sample = (elevationMeters: number) => ({
  elevationMeters,
  elevationSource: "dem" as const,
  elevationConfidence: "high" as const,
});
describe("coordinate isolation", () => {
  it("ignores accidental summit matches and never caches request overrides", async () => {
    const provider = { getElevationForLocation: vi.fn(async () => sample(42)) };
    const service = new TerrainElevationService(provider);
    const a = point(39.9, 116.4, "黄山");
    expect(
      (await service.getElevationForLocation({ ...a, elevationMeters: 1800 })).elevationMeters,
    ).toBe(1800);
    for (const input of [
      a,
      point(39.9, 116.4),
      point(30.0628, 118.171),
      point(30.1328, 118.171, "黄山光明顶"),
    ]) {
      const result = await service.getElevationForLocation(input);
      expect(result.terrainProfile).toMatchObject({
        latitudeWgs84: input.coordinate.latitude,
        longitudeWgs84: input.coordinate.longitude,
        terrainType: "unknown",
        localReliefMeters: null,
        elevationMeters: 42,
      });
    }
    expect(provider.getElevationForLocation).toHaveBeenCalledTimes(3);
  });
  it("uses each requested coordinate across deterministic regional samples including below sea level", async () => {
    let seed = 713;
    const random = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    const provider = {
      getElevationForLocation: vi.fn(async ({ coordinate: c }: TerrainAnalysisInput) =>
        sample(Math.round((c.longitude - 90) * 10 + c.latitude)),
      ),
    };
    const service = new TerrainElevationService(provider);
    for (const [lat, lon] of [
      [42.94, 89.18],
      [39.9, 116.4],
      [29.65, 91.12],
      [30.25, 120.16],
      [18.25, 109.51],
      [45.75, 126.63],
      [34.52, 112.46],
      [25, 102.7],
    ] as const) {
      for (let i = 0; i < 30; i++) {
        const input = point(
          lat + random() * 0.2 - 0.1,
          lon + random() * 0.2 - 0.1,
          ["山", "黄山", "老君山金顶", "三清山"][i % 4],
        );
        const result = await service.getElevationForLocation(input);
        expect(result.elevationMeters).toBe(
          Math.round((input.coordinate.longitude - 90) * 10 + input.coordinate.latitude),
        );
      }
    }
    expect(provider.getElevationForLocation).toHaveBeenCalledTimes(240);
  });
  it("discards foreign metadata, rejects invalid coordinates and retries missing heights", async () => {
    const wrong = buildSpotTerrainProfile({ ...point(30, 110), elevationMeters: 4321 });
    const getElevationForLocation = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(sample(99999))
      .mockResolvedValueOnce(sample(-125));
    const service = new TerrainElevationService({ getElevationForLocation });
    const input = { ...point(42.8, 89.3), terrainProfile: wrong };
    await expect(service.getElevationForWgs84(91, 112)).rejects.toThrow();
    for (const expected of [null, null, -125])
      expect((await service.getElevationForLocation(input)).elevationMeters).toBe(expected);
  });
  it("does not interpret an empty elevation string as sea level", async () => {
    const provider = new OpenMeteoElevationProvider({
      fetcher: async () => Response.json({ elevation: [" "] }),
    });
    expect((await provider.getElevationForLocation(point(30, 114))).elevationMeters).toBeNull();
  });
});
