import { AdminShell } from "../components/admin-shell";
import { AdminSettingsClient } from "../components/admin-settings-client";
import { AdminHostingNote } from "../components/admin-workspace-sections";
import { SupportSettingsNav } from "../components/support-settings-nav";

export default function AdminPage() {
  return (
    <AdminShell title="网站设置" description="管理网站基本信息和显示偏好。">
      <SupportSettingsNav />
      <AdminSettingsClient />
      <AdminHostingNote />
    </AdminShell>
  );
}
