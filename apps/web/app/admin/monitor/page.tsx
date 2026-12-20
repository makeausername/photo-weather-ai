import { AdminShell } from "../components/admin-shell";
import { AdminMonitor } from "../components/admin-monitor";
export default function MonitorPage() {
  return (
    <AdminShell title="服务监控" description="检查请求成功率、响应时间与资源占用。">
      <AdminMonitor />
    </AdminShell>
  );
}
