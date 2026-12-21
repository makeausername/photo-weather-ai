"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useRef, type ReactNode } from "react";
import { AdminIcon } from "./admin-icon";
import { AdminSessionBadge } from "./admin-session-badge";
import { usePublicSiteSettings } from "../../../components/public-site-settings";
import { useAdminHref, useAdminPreview } from "./admin-data-context";

export const adminNavigation = [
  { href: "/admin", label: "运行总览", icon: "grid", short: "总览" },
  { href: "/admin/providers/weather", label: "天气数据", icon: "cloud", short: "天气" },
  { href: "/admin/terrain", label: "地形数据", icon: "mountain", short: "地形" },
  { href: "/admin/monitor", label: "服务监控", icon: "monitor", short: "监控" },
  { href: "/admin/providers/geo", label: "地图服务", icon: "map", short: "地图" },
  { href: "/admin/viewpoints", label: "摄影机位", icon: "pin", short: "机位" },
  { href: "/admin/calibration", label: "预报校准", icon: "chart", short: "校准" },
  { href: "/admin/audit", label: "操作日志", icon: "log", short: "日志" },
  { href: "/admin/settings", label: "网站设置", icon: "settings", short: "设置" },
] as const;
function activeModule(pathname: string, href: string) {
  const path = pathname.replace(/^\/admin-preview(?=\/|$)/, "/admin");
  return href === "/admin" ? path === href : path === href || path.startsWith(`${href}/`);
}
function Navigation({
  pathname,
  mode = "side",
  onSelect,
}: {
  pathname: string;
  mode?: "side" | "dock" | "more";
  onSelect?: () => void;
}) {
  const hrefFor = useAdminHref();
  return adminNavigation.map((item, index) => {
    if ((mode === "dock" && index >= 4) || (mode === "more" && index < 4)) return null;
    return (
      <Link
        key={item.href}
        href={hrefFor(item.href)}
        className="aw-nav-link"
        onClick={onSelect}
        aria-current={activeModule(pathname, item.href) ? "page" : undefined}
      >
        <AdminIcon name={item.icon} />
        <strong>{mode === "dock" ? item.short : item.label}</strong>
      </Link>
    );
  });
}
export function MobileAdminNavigation({ pathname }: { readonly pathname: string }) {
  const sheet = useRef<HTMLDialogElement>(null);
  const close = () => sheet.current?.close();
  const other = adminNavigation.slice(4).some((i) => activeModule(pathname, i.href));
  return (
    <>
      <nav className="aw-mobile-nav" aria-label="移动端后台导航">
        <Navigation pathname={pathname} mode="dock" />
        <button
          type="button"
          aria-haspopup="dialog"
          data-active={other}
          onClick={() => sheet.current?.showModal()}
        >
          <AdminIcon name="menu" />
          更多
        </button>
      </nav>
      <dialog
        ref={sheet}
        className="aw-sheet"
        aria-labelledby="aw-sheet-label"
        onClick={(e) => {
          if (e.target === sheet.current) close();
        }}
      >
        <section>
          <div className="ops-title">
            <h2 id="aw-sheet-label">更多管理功能</h2>
            <button type="button" onClick={close} aria-label="关闭菜单">
              ✕
            </button>
          </div>
          <Navigation mode="more" pathname={pathname} onSelect={close} />
          <Link href="/" className="aw-nav-link">
            <AdminIcon name="next" />
            返回网站
          </Link>
        </section>
      </dialog>
    </>
  );
}
export function AdminShell({
  title,
  description,
  children,
}: {
  readonly title: string;
  readonly description: string;
  readonly children: ReactNode;
}) {
  const pathname = usePathname() ?? "/admin";
  const { config: siteSettings } = usePublicSiteSettings();
  const preview = useAdminPreview();
  const hrefFor = useAdminHref();
  return (
    <main className="admin-workspace aw-console">
      <a className="aw-skip" href="#workspace-body">
        跳至主要内容
      </a>
      <aside className="aw-sidebar">
        <Link href={hrefFor("/admin")} className="aw-brand">
          <svg width="36" height="36" viewBox="0 0 42 38" aria-hidden="true">
            <circle cx="29" cy="10" r="7" fill="#f9a746" />
            <path
              d="M2 29L16 11l10 12 5-6 9 12M4 34h34M13 25l4-5 3 4"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.8"
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          </svg>
          <span>
            <strong>{siteSettings.name}</strong>
            <small>管理后台</small>
          </span>
        </Link>
        <nav className="aw-desktop-nav" aria-label="后台主导航">
          <Navigation pathname={pathname} />
        </nav>
        <div className="aw-sidebar-note">
          <Link href="/">返回网站 ↗</Link>
        </div>
      </aside>
      <section className="aw-main">
        <header className="aw-topbar">
          <div className="aw-page-heading">
            <span className="aw-mobile-brand">{siteSettings.name}</span>
            <h1>{title}</h1>
            <p>{description}</p>
          </div>
          <div className="aw-header-actions">
            <Link href="/">返回网站 ↗</Link>
            {preview ? <span className="aw-preview-tag">本地预览</span> : <AdminSessionBadge />}
          </div>
        </header>
        <MobileAdminNavigation pathname={pathname} />
        <div className="aw-content" id="workspace-body" tabIndex={-1}>
          {preview && (
            <details className="aw-preview-notice">
              <summary>本地界面预览</summary>
              <p>当前显示示例配置；保存、连接测试和校准任务不会执行。正式后台使用管理员登录。</p>
            </details>
          )}
          {children}
        </div>
      </section>
    </main>
  );
}
