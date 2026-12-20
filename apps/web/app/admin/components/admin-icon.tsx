const icons = {
  grid: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  cloud: "M6 19a5 5 0 0 1-1-10 7 7 0 0 1 13-1 5.5 5.5 0 0 1 0 11Z",
  map: "M2 5l6-3 8 3 6-3v17l-6 3-8-3-6 3zM8 2v17M16 5v17",
  mountain: "M2 20L10 5l5 9 3-5 5 11zM7 11l3 1 2-2",
  chart: "M4 19V9M11 19V4M18 19v-6M2 21h20",
  log: "M5 3h14v18H5zM9 8h6M9 12h6M9 16h4",
  settings: "M3 6h6m4 0h8M3 12h10m4 0h4M3 18h4m4 0h10M9 4v4m8 2v4m-10 2v4",
  bell: "M5 9a7 7 0 1 1 14 0v5l2 4H3l2-4zM10 21h4",
  chevron: "M9 5l7 7-7 7",
  menu: "M3 6h18M3 12h18M3 18h18",
  next: "M3 11h18M15 5l6 6-6 6",
  search: "M16 16l5 5M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0",
  check: "M5 12l5 5L20 6",
  alert: "M12 2L2 20h20zM12 9v4m0 3v.2",
  monitor: "M3 12h5l3-8 4 16 3-8h4",
  target: "M12 2v5m0 10v5M2 12h5m10 0h5M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0",
  server: "M3 5h18v6H3zM3 14h18v6H3zM6 8h.2M6 17h.2",
  calendar: "M4 8h16M6 3v4m12-4v4M3 5h18v16H3zM8 12h2m4 0h2m-8 4h2",
  refresh: "M4 4v6h6M20 20v-6h-6M4 10a8 8 0 0 1 15-3M20 14a8 8 0 0 1-15 3",
  pin: "M12 2a7 7 0 0 0-7 7c0 5 7 13 7 13s7-8 7-13a7 7 0 0 0-7-7zM14 9a2 2 0 1 1-4 0 2 2 0 1 1 4 0",
  layers: "M2 8l10-5 10 5-10 5zM2 12l10 5 10-5M2 16l10 5 10-5",
  moon: "M18 16a8 8 0 0 1-10-11 9 9 0 1 0 11 10zM18 2v6m-3-3h6",
};
export type AdminIconName = keyof typeof icons;
export function AdminIcon({ name }: { name: AdminIconName }) {
  return (
    <svg
      className="aw-icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeLinejoin="round"
      strokeLinecap="round"
      strokeWidth="1.75"
      width="20"
      height="20"
      aria-hidden="true"
    >
      <path d={icons[name]} />
    </svg>
  );
}
