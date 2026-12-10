import type { ChatSummary } from "../../services/chat/chatRepository";
import { Icon, type IconName } from "../ui/Icon";

export type WorkspaceId = "dashboard" | "assistant";

interface AppSidebarProps {
  chats: ChatSummary[];
  activeChatId: string;
  activeWorkspace: WorkspaceId;
  collapsed: boolean;
  searchQuery: string;
  localAiReady: boolean;
  modelsLoaded: boolean;
  onToggleCollapsed: () => void;
  onWorkspaceChange: (workspace: WorkspaceId) => void;
  onNewChat: () => void;
  onSelectChat: (chatId: string) => void;
}

const workspaces: Array<{ id: WorkspaceId | "code" | "image" | "projects"; label: string; icon: IconName; enabled: boolean }> = [
  { id: "dashboard", label: "Dashboard", icon: "dashboard", enabled: true },
  { id: "assistant", label: "Assistant", icon: "assistant", enabled: true },
  { id: "code", label: "Code Studio", icon: "code", enabled: false },
  { id: "image", label: "Image Studio", icon: "image", enabled: false },
  { id: "projects", label: "Projects", icon: "folder", enabled: false },
];

function formatChatTime(timestamp: number): string {
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return "";
  const now = new Date();
  const sameDay = date.toDateString() === now.toDateString();
  if (sameDay) {
    return date.toLocaleTimeString("uk-UA", { hour: "2-digit", minute: "2-digit" });
  }
  const days = Math.floor((now.getTime() - date.getTime()) / 86_400_000);
  if (days === 1) return "Вчора";
  if (days > 1 && days < 7) return `${days} дн.`;
  return date.toLocaleDateString("uk-UA", { day: "2-digit", month: "2-digit" });
}

export default function AppSidebar({
  chats,
  activeChatId,
  activeWorkspace,
  collapsed,
  searchQuery,
  localAiReady,
  modelsLoaded,
  onToggleCollapsed,
  onWorkspaceChange,
  onNewChat,
  onSelectChat,
}: AppSidebarProps) {
  const normalizedQuery = searchQuery.trim().toLocaleLowerCase("uk-UA");
  const visibleChats = chats.filter((chat) =>
    !normalizedQuery || chat.title.toLocaleLowerCase("uk-UA").includes(normalizedQuery),
  );

  return (
    <aside className={`sonne-sidebar ${collapsed ? "is-collapsed" : ""}`} aria-label="Основна навігація">
      <div className="sonne-sidebar__brand">
        <div className="sonne-brand-mark" aria-hidden="true"><span /></div>
        {!collapsed && <span className="sonne-brand-name">SONNE</span>}
        <button
          className="sonne-icon-button sonne-sidebar__collapse"
          type="button"
          onClick={onToggleCollapsed}
          aria-label={collapsed ? "Розгорнути навігацію" : "Згорнути навігацію"}
          title={collapsed ? "Розгорнути" : "Згорнути"}
        >
          <Icon name={collapsed ? "chevron-right" : "chevron-left"} size={17} />
        </button>
      </div>

      <div className="sonne-sidebar__primary-action">
        <button className="sonne-new-chat" type="button" onClick={onNewChat} title="Новий чат">
          <Icon name="plus" size={18} />
          {!collapsed && <span>Новий чат</span>}
        </button>
      </div>

      <nav className="sonne-sidebar__workspaces" aria-label="Workspaces">
        {!collapsed && <div className="sonne-sidebar__section-label">WORKSPACES</div>}
        {workspaces.map((workspace) => (
          <button
            key={workspace.id}
            type="button"
            className={`sonne-nav-item ${activeWorkspace === workspace.id ? "is-active" : ""} ${!workspace.enabled ? "is-disabled" : ""}`}
            disabled={!workspace.enabled}
            onClick={() => {
              if (workspace.enabled) onWorkspaceChange(workspace.id as WorkspaceId);
            }}
            title={collapsed ? workspace.label : !workspace.enabled ? `${workspace.label} — готується` : undefined}
            aria-current={activeWorkspace === workspace.id ? "page" : undefined}
          >
            <Icon name={workspace.icon} size={18} />
            {!collapsed && <span>{workspace.label}</span>}
            {!collapsed && !workspace.enabled && <small>Soon</small>}
          </button>
        ))}
      </nav>

      <section className="sonne-sidebar__history" aria-label="Історія чатів">
        <div className="sonne-sidebar__history-heading">
          {!collapsed && <span className="sonne-sidebar__section-label">ІСТОРІЯ ЧАТІВ</span>}
          {!collapsed && <span className="sonne-sidebar__history-count">{chats.length}</span>}
          {collapsed && <Icon name="message" size={18} />}
        </div>
        <div className="sonne-sidebar__chat-list">
          {visibleChats.length === 0 && !collapsed && (
            <p className="sonne-sidebar__empty">{chats.length ? "Чатів не знайдено" : "Поки немає розмов"}</p>
          )}
          {visibleChats.map((chat) => (
            <button
              type="button"
              key={chat.id}
              className={`sonne-chat-link ${activeChatId === chat.id && activeWorkspace === "assistant" ? "is-active" : ""}`}
              onClick={() => onSelectChat(chat.id)}
              title={collapsed ? chat.title : undefined}
              aria-label={chat.title || "Новий чат"}
            >
              <Icon name="message" size={15} />
              {!collapsed && <span className="sonne-chat-link__title">{chat.title || "Новий чат"}</span>}
              {!collapsed && <time>{formatChatTime(chat.updatedAt)}</time>}
            </button>
          ))}
        </div>
      </section>

      <div className="sonne-sidebar__footer">
        <button className="sonne-nav-item is-disabled" type="button" disabled title="Налаштування будуть додані окремим Workspace">
          <Icon name="settings" size={18} />
          {!collapsed && <span>Налаштування</span>}
        </button>
        <div className={`sonne-sidebar__system ${localAiReady ? "is-ready" : modelsLoaded ? "is-offline" : "is-loading"}`} title={localAiReady ? "Локальний AI доступний" : modelsLoaded ? "Локальний AI недоступний" : "Перевіряю локальний AI"}>
          <span className="sonne-local-status__dot" />
          {!collapsed && <span>{localAiReady ? "Local AI готовий" : modelsLoaded ? "Local AI offline" : "Перевірка Local AI"}</span>}
        </div>
      </div>
    </aside>
  );
}
