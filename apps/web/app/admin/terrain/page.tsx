import { AdminShell } from "../components/admin-shell";
import { AdminTerrain } from "../components/admin-terrain";
export default function TerrainPage() {
  return (
    <AdminShell title="地形数据" description="按 WGS84 坐标核对机位海拔、剖面和预报。">
      <AdminTerrain />
    </AdminShell>
  );
}
