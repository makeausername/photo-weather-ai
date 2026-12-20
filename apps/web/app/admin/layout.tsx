import type { ReactNode } from "react";
import { AdminAuthGate } from "./components/admin-auth-gate";
import "./operations.css";

export const viewport = {
  themeColor: "#153e36",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  interactiveWidget: "resizes-content",
} as const;

type AdminLayoutProps = {
  readonly children: ReactNode;
};

export default function AdminLayout({ children }: AdminLayoutProps) {
  return <AdminAuthGate>{children}</AdminAuthGate>;
}
