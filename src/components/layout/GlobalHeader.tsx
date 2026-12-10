import { Icon } from "../ui/Icon";

interface GlobalHeaderProps {
  workspaceLabel: string;
  searchQuery: string;
  onSearchChange: (value: string) => void;
  localAiReady: boolean;
  modelsLoaded: boolean;
  modelsCount: number;
  onStop?: () => void;
}

export default function GlobalHeader({
  workspaceLabel,
  searchQuery,
  onSearchChange,
  localAiReady,
  modelsLoaded,
  modelsCount,
  onStop,
}: GlobalHeaderProps) {
  return (
    <header className="sonne-global-header">
      <div className="sonne-global-header__left">
        <label className="sonne-global-search">
          <Icon name="search" size={17} />
          <input
            type="search"
            value={searchQuery}
            onChange={(event) => onSearchChange(event.target.value)}
            placeholder="Пошук чатів..."
            aria-label="Пошук чатів"
          />
        </label>
        <span className="sonne-global-header__workspace">{workspaceLabel}</span>
      </div>
      <div className="sonne-global-header__right">
        {onStop && <button type="button" className="ghost-btn" onClick={onStop}>Зупинити генерацію</button>}
        <span className={`sonne-local-status ${localAiReady ? "is-ready" : "is-offline"}`}>
          <span className="sonne-local-status__dot" />
          <span>Local AI</span>
          <span className="sonne-local-status__detail">
            {localAiReady ? `${modelsCount} ${modelsCount === 1 ? "модель" : "моделей"}` : modelsLoaded ? "Offline" : "Перевірка"}
          </span>
        </span>
      </div>
    </header>
  );
}
