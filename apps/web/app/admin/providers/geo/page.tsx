import { MapServicesPanel } from "../../components/map-services-panel";
import { AdminShell } from "../../components/admin-shell";
import { AdminProvidersClient } from "../../components/admin-providers-client";

export default function AdminPage() {
  return (
    <AdminShell title="地图服务" description="分别选择底图和地点搜索，查看调用量与额度预警。">
      <MapServicesPanel />
      <AdminProvidersClient providerType="geo" />
    </AdminShell>
  );
}
