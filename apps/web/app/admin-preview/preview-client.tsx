"use client";
import "../admin/operations.css";
import { AdminDataContext } from "../admin/components/admin-data-context";
import { AdminTerrain } from "../admin/components/admin-terrain";
import { AdminViewpoints } from "../admin/components/admin-viewpoints";
import { AdminMonitor } from "../admin/components/admin-monitor";
import { AdminShell } from "../admin/components/admin-shell";
import { SupportSettingsNav } from "../admin/components/support-settings-nav";
import { SupportManager } from "../admin/components/support-manager";
import { AdminDashboardClient } from "../admin/components/admin-dashboard-client";
import { AdminProvidersClient } from "../admin/components/admin-providers-client";
import { AdminSettingsClient } from "../admin/components/admin-settings-client";
import { AdminAuditClient } from "../admin/components/admin-audit-client";
import { AdminCalibrationClient } from "../admin/components/admin-calibration-client";
import { AdminHostingNote } from "../admin/components/admin-workspace-sections";
import { previewAdminRequest } from "./preview-data";
const context = { request: previewAdminRequest, preview: true };
export const previewSections = {
  "settings/support": { title: "自愿支持", description: "管理打赏入口、收款码和匿名访问统计。" },
  "": { title: "运行总览", description: "查看数据服务状态，完成网站配置。" },
  "providers/weather": {
    title: "天气数据",
    description: "配置和风天气与 Open-Meteo，查看连接状态。",
  },
  "providers/geo": {
    title: "高德地图",
    description: "配置地图底图、地点搜索和坐标服务。",
  },
  terrain: { title: "地形数据", description: "机位诊断" },
  viewpoints: { title: "摄影机位", description: "浏览原始机位，预览模式不修改数据。" },
  monitor: { title: "服务监控", description: "服务采样与响应时间" },
  settings: { title: "网站设置", description: "管理网站基本信息和显示偏好。" },
  audit: { title: "操作日志", description: "查看配置变更与后台任务记录。" },
  calibration: { title: "预报校准", description: "记录实际观测，对照预报结果。" },
} as const;
export function AdminPreviewClient({
  section,
}: {
  readonly section: keyof typeof previewSections;
}) {
  const heading = previewSections[section];
  return (
    <AdminDataContext.Provider value={context}>
      <AdminShell {...heading}>
        {section === "" && <AdminDashboardClient />}
        {section === "terrain" && <AdminTerrain />}
        {section === "viewpoints" && <AdminViewpoints />}
        {section === "monitor" && <AdminMonitor />}
        {section === "providers/weather" && (
          <>
            <AdminProvidersClient providerType="weather" />
          </>
        )}
        {section === "providers/geo" && (
          <>
            <AdminProvidersClient providerType="geo" />
          </>
        )}
        {section === "settings/support" && (
          <>
            <SupportSettingsNav support />
            <SupportManager />
          </>
        )}
        {section === "settings" && (
          <>
            <SupportSettingsNav />
            <AdminSettingsClient />
            <AdminHostingNote />
          </>
        )}
        {section === "audit" && (
          <>
            <AdminAuditClient />
          </>
        )}
        {section === "calibration" && (
          <>
            <AdminCalibrationClient />
          </>
        )}
      </AdminShell>
    </AdminDataContext.Provider>
  );
}
