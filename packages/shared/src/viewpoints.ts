import { coverage } from "./viewpoint-coverage.js";

// Even–odd containment for closed rings in thousandths of a degree.
function contains(ring: number[], x: number, y: number) {
  let inside = false;
  for (let i = 2; i < ring.length; i += 2) {
    const ax = ring[i - 2]!,
      ay = ring[i - 1]!,
      bx = ring[i]!,
      by = ring[i + 1]!;
    if (ay > y !== by > y && x < ax + ((bx - ax) * (y - ay)) / (by - ay)) inside = !inside;
  }
  return inside;
}
export function checkViewpointRegion({
  latitude,
  longitude,
  province,
}: Pick<Viewpoint, "latitude" | "longitude" | "province">) {
  const matches = Object.entries(coverage)
    .filter(([, polygons]) =>
      polygons.some(([shell, ...holes]) => {
        const covers = (ring: number[]) => contains(ring, longitude * 1000, latitude * 1000);
        return shell && covers(shell) && !holes.some(covers);
      }),
    )
    .map(([name]) => name);
  if (matches.includes(province))
    return {
      matches,
      conflict: false,
      message: matches.length > 1 ? "分区交界附近，请人工确认归属。" : "",
    };
  return {
    matches,
    conflict: true,
    message: matches.length
      ? "坐标更接近" + matches.join("、") + "分区，与所选" + province + "不符。请核对省份和经纬度。"
      : "此处不在已知分区范围内，请核对坐标。",
  };
}

export const viewpointScenes = {
  general: "综合",
  mountain: "山峰",
  lake: "湖泊河流",
  coast: "海岸",
  city: "城市",
  valley: "峡谷草原",
  terrace: "梯田",
  snow: "雪山冰川",
  heritage: "古建筑",
  night: "城市夜景",
} as const;
export const viewpointRegions =
  "11北京 12天津 13河北 14山西 15内蒙古 21辽宁 22吉林 23黑龙江 31上海 32江苏 33浙江 34安徽 35福建 36江西 37山东 41河南 42湖北 43湖南 44广东 45广西 46海南 50重庆 51四川 52贵州 53云南 54西藏 61陕西 62甘肃 63青海 64宁夏 65新疆 71台湾 81香港 82澳门"
    .split(" ")
    .map((s) => ({ name: s.slice(2), code: "156" + s.slice(0, 2) + "0000" }));
export type Viewpoint = {
  name: string;
  province: string;
  latitude: number;
  longitude: number;
  scene: keyof typeof viewpointScenes;
  aliases: string;
};
export type ViewpointReview = {
  id: string;
  revision: number;
  state: "draft" | "verified" | "hidden" | "reset";
  point: Viewpoint;
  published: Viewpoint | null;
  hidden: boolean;
  note: string;
  updatedAt: string;
};
export type PublicViewpoints = { verified: (Viewpoint & { id: string })[]; hidden: string[] };
