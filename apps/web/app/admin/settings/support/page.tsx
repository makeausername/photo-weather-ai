import { AdminShell } from "../../components/admin-shell";
import { SupportSettingsNav } from "../../components/support-settings-nav";
import { SupportManager } from "../../components/support-manager";
export default function SupportPage() {
  return (
    <AdminShell title="自愿支持" description="管理打赏入口、收款码和访问统计。">
      <SupportSettingsNav support />
      <SupportManager />
    </AdminShell>
  );
}
