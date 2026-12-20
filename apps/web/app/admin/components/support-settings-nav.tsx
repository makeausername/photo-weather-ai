"use client";
import Link from "next/link";
import { useAdminHref } from "./admin-data-context";
export function SupportSettingsNav({ support = false }: { support?: boolean }) {
  const href = useAdminHref();
  return (
    <nav aria-label="网站设置分区" className="aw-subnav">
      <Link href={href("/admin/settings")} aria-current={!support ? "page" : undefined}>
        基本设置
      </Link>
      <Link href={href("/admin/settings/support")} aria-current={support ? "page" : undefined}>
        打赏管理与统计
      </Link>
    </nav>
  );
}
