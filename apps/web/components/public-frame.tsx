"use client";

import { createContext, useContext, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { PublicHeader } from "./public-header";
import { SiteFooter } from "./site-footer";
import { SupportProvider } from "./voluntary-support";

const PublicFrameContext = createContext(false);
export const usePublicFrame = () => useContext(PublicFrameContext);

/** Keep navigation and account state mounted across public route transitions. */
export function PublicFrame({ children }: { readonly children: ReactNode }) {
  const pathname = usePathname() ?? "/";
  if (
    pathname === "/admin" ||
    pathname.startsWith("/admin/") ||
    pathname === "/admin-preview" ||
    pathname.startsWith("/admin-preview/")
  )
    return children;
  return (
    <PublicFrameContext.Provider value={true}>
      <SupportProvider>
        <div className="photo-app">
          <div className="pw-app">
            <a className="pw-skip" href="#photo-content">
              跳至主要内容
            </a>
            <PublicHeader />
            <div className="min-w-0 flex-1" id="photo-content" tabIndex={-1}>
              {children}
            </div>
            <SiteFooter />
          </div>
        </div>
      </SupportProvider>
    </PublicFrameContext.Provider>
  );
}
