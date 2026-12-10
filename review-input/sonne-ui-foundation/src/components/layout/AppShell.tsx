import type { ReactNode } from "react";

interface AppShellProps {
  children: ReactNode;
  sidebar: ReactNode;
  header: ReactNode;
  ambient: ReactNode;
  sidebarCollapsed: boolean;
  isGenerating: boolean;
}

export default function AppShell({
  children,
  sidebar,
  header,
  ambient,
  sidebarCollapsed,
  isGenerating,
}: AppShellProps) {
  return (
    <div
      className={`sonne-v2-shell ${sidebarCollapsed ? "is-sidebar-collapsed" : ""}`}
      data-generating={isGenerating ? "true" : "false"}
    >
      {ambient}
      {sidebar}
      <div className="sonne-app-main">
        {header}
        {children}
      </div>
    </div>
  );
}
