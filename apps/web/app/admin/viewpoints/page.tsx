import { AdminShell } from "../components/admin-shell";
import { AdminViewpoints } from "../components/admin-viewpoints";

export default function ViewpointsPage() {
  return (
    <AdminShell title="摄影机位" description="核对位置、修正资料，管理前台可检索的拍摄点。">
      <AdminViewpoints />
    </AdminShell>
  );
}
