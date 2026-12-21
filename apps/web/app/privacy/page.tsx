import type { Metadata } from "next";
import { LegalInfoPage } from "../../components/legal-info-page";

export const metadata: Metadata = {
  title: "隐私政策 - 逐光天气",
};

export default function PrivacyPage() {
  return (
    <LegalInfoPage
      eyebrow="隐私"
      title="隐私政策"
      description="逐光天气仅围绕摄影天气判断和服务安全处理必要信息。"
      sections={[
        {
          title: "地点与查询",
          text: "地点、坐标、预报范围和题材选择用于生成天气与拍摄窗口判断。查询坐标发送至本站服务，再请求和风天气或 Open-Meteo。定位只在主动点击时请求浏览器授权。",
        },
        {
          title: "地图与地点搜索",
          text: "按当前配置，浏览器可能直接向高德地图或天地图请求可视区域的底图。搜索词由本站转交 Open-Meteo、高德地图或天地图。查询附近地名时，所选坐标会转交启用反查的服务商。地图用量统计按接口和日期汇总请求与失败次数，统计表不保存关键词和坐标。",
        },
        {
          title: "本机保存",
          text: "本站无需注册。收藏、最近地点及预报缓存保存在当前浏览器，不跨设备同步。高德和天地图的地点在收藏与最近地点中按机位坐标保存。清理浏览器网站数据可移除这些记录。",
        },
        {
          title: "自愿支持",
          text: "支持入口按北京时间和展示位置汇总可见次数、弹窗打开次数和保存按钮点击次数。统计表不保存个人身份、机位或付款信息。实际付款在你选择的支付应用中完成。",
        },
        {
          title: "安全与运维",
          text: "必要的请求日志、错误信息和审计记录用于排查故障、防止滥用和保持系统稳定。",
        },
        {
          title: "联系",
          text: "如需处理隐私相关问题，可通过帮助与联系页面提交说明。",
        },
      ]}
    />
  );
}
