// Nine requested WGS84 positions, north-west to south-east. Values are nullable
// so upstream gaps cannot turn into calm wind, clear skies or zero temperature.
export type MapSample = {
  low: number | null;
  temperature: number | null;
  speed: number | null;
  direction: number | null;
};
export type MapField = {
  bounds: [number, number, number, number]; // south, west, north, east
  fetchedAt: number;
  frames: { time: number; samples: MapSample[] }[];
};
