import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { type WorkspaceId } from "../components/layout/AppSidebar";
import { readLocalPreference, writeLocalPreference } from "../utils/preferences";

function readInitialWorkspace(): WorkspaceId {
  const stored = readLocalPreference("sonne.activeWorkspace", "dashboard");
  return stored === "assistant" ? "assistant" : "dashboard";
}

function readInitialSidebarState(): boolean {
  return readLocalPreference("sonne.sidebarCollapsed", window.matchMedia("(max-width: 820px)").matches ? "true" : "false") === "true";
}

export function useWorkspacePreferences() {
  const [activeWorkspace, setActiveWorkspace] = useState<WorkspaceId>(readInitialWorkspace);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(readInitialSidebarState);
  const [importNotice, setImportNotice] = useState(false);
  useEffect(() => {
    // Native import errors have no chat identifier. Keep them application-wide.
    let active = true;
    const listener = listen("attachments-import-error", () => { if (active) setImportNotice(true); });
    void listener.catch(() => undefined);
    return () => { active = false; void listener.then(unlisten => unlisten()).catch(() => undefined); };
  }, []);
  const [chatSearch, setChatSearch] = useState("");
  useEffect(() => {
    writeLocalPreference("sonne.activeWorkspace", activeWorkspace);
  }, [activeWorkspace]);

  useEffect(() => {
    writeLocalPreference("sonne.sidebarCollapsed", String(sidebarCollapsed));
  }, [sidebarCollapsed]);

  return { activeWorkspace, setActiveWorkspace, sidebarCollapsed, setSidebarCollapsed,
    importNotice, setImportNotice, chatSearch, setChatSearch };
}
