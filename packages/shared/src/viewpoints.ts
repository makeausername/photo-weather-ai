export const viewpointScenes = {
  general: "综合",
  mountain: "山峰",
  lake: "湖泊河流",
  coast: "海岸",
  city: "城市",
  valley: "峡谷草原",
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
