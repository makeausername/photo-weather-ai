import type { Metadata } from "next";
import { LegalInfoPage } from "../../components/legal-info-page";

export const metadata: Metadata = {
  title: "帮助与联系 - 逐光天气",
};

export default function HelpPage() {
  return (
    <LegalInfoPage
      showSupport
      eyebrow="支持"
      title="帮助与联系"
      description="如果结果异常、地点信息不准确或需要反馈产品问题，请提供清晰的地点、时间和页面信息。"
      sections={[
        {
          title: "如何选机位",
          text: "打开地点查询，进入「机位库」按地区、拍摄场景或当前机位周边筛选。也可以在线搜索、直接输入坐标，或从「导入机位」读取照片 GPS、GPX、CSV 和 TXT。核对坐标及场景后，可在地图上拖动准星微调。公开点位仅供参考，出发前请确认通行情况。",
        },
        {
          title: "如何读朝霞和晚霞预报",
          text: "先选朝霞或晚霞，再点日期下的分数查看拍摄时段和方位。满分 100 分代表条件适宜程度，评分不是发生概率。— 表示资料不足，已过表示时段结束。时间以页面标注的时区为准。",
        },
        {
          title: "预报夜和模拟夜有什么区别",
          text: "顶部日期决定整晚的气象预报。星图内另选日期只切换天文模拟，超出覆盖范围时不显示天气。点返回预报夜即可重新与下方分析同步。",
        },
        {
          title: "结果反馈",
          text: "反馈天气判断时，请说明地点、日期、预报范围、题材目标和实际观察到的云层、光线或风险情况。",
          href: "mailto:info@ruilianke.com?subject=%E9%80%90%E5%85%89%E5%A4%A9%E6%B0%94%E5%8F%8D%E9%A6%88",
          linkLabel: "发送反馈至 info@ruilianke.com",
        },
        {
          title: "定位与坐标",
          text: "地点名称、WGS84 坐标、海拔、题材目标和现场观察会影响结果质量，欢迎补充准确资料。",
        },
        {
          title: "免费使用与本机收藏",
          text: "全部题材免费开放，无需注册。搜索地点或输入 WGS84 坐标即可查询。收藏和最近地点只保存在当前浏览器，清理网站数据后会丢失，不会跨设备同步。",
        },
        {
          title: "安全问题",
          text: "遇到安全、隐私或合规问题时，请优先说明影响范围和复现步骤，便于快速排查。",
        },
      ]}
    />
  );
}
