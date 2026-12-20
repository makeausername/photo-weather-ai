import { z } from "zod";

export const supportPlacements = ["sun", "stars", "map", "weather", "help", "footer"] as const;
export type SupportPlacement = (typeof supportPlacements)[number];
export const placementNames: Record<SupportPlacement, string> = {
  sun: "朝霞晚霞",
  stars: "星空银河",
  map: "云海地图",
  weather: "天气预报",
  help: "帮助与联系",
  footer: "网站页脚",
};
export const supportChannels = ["wechat", "alipay"] as const;
export type SupportChannel = (typeof supportChannels)[number];
export const channelNames = { wechat: "微信", alipay: "支付宝" };
export const supportActions = ["views", "opens", "wechatSaves", "alipaySaves"] as const;
export type SupportAction = (typeof supportActions)[number];
export const supportInfoSchema = z.object({
  revision: z.number().int().min(0).max(2147483646),
  enabled: z.boolean(),
  placements: z
    .array(z.enum(supportPlacements))
    .max(supportPlacements.length)
    .refine((list) => new Set(list).size === list.length),
  title: z.string().trim().min(1).max(32),
  thanks: z.string().trim().min(1).max(120),
});
export type SupportInfo = z.infer<typeof supportInfoSchema>;
export type SupportCodes = Record<SupportChannel, string | null>;
export type SupportConfig = SupportInfo & SupportCodes;
export const emptySupport: SupportConfig = {
  revision: 0,
  enabled: false,
  placements: [...supportPlacements],
  title: "这次预报帮到你了吗？",
  thanks: "你的支持会用于服务器和天气数据开销。",
  wechat: null,
  alipay: null,
};
export type SupportDayRow = Record<SupportAction, number> & {
  day: string;
  placement: SupportPlacement;
};
export type SupportReport = { today: string; rows: SupportDayRow[] };
export function supportDate(time: number, daysAgo = 0) {
  return new Date(time + 8 * 3600000 - daysAgo * 86400000).toISOString().slice(0, 10);
}
