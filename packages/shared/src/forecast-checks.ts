export type VerificationRow = {
  groupName: string;
  total: number;
  matched: number;
  pending: number;
  temp: number | null;
  wind: number | null;
  cloud: number | null;
  hits: number;
  misses: number;
  falseAlarms: number;
  dry: number;
  latest: string | null;
};
export type VerificationReport = {
  stations: number;
  rows: VerificationRow[];
};
