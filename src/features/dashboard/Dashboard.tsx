import type { ChatSummary } from "../../services/chat/chatRepository";
import { Icon } from "../../components/ui/Icon";
import SonneSphere from "../../components/sonne-core/SonneSphere";

interface DashboardProps {
  chats: ChatSummary[];
  models: string[];
  modelsLoaded: boolean;
  sphereState: "idle" | "thinking" | "generating" | "completed" | "error";
  onOpenAssistant: () => void;
  onNewChat: () => void;
  onOpenChat: (chatId: string) => void;
}

function formatRelativeTime(timestamp: number): string {
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return "";
  const minutes = Math.max(0, Math.floor((Date.now() - date.getTime()) / 60_000));
  if (minutes < 1) return "щойно";
  if (minutes < 60) return `${minutes} хв тому`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} год тому`;
  const days = Math.floor(hours / 24);
  if (days === 1) return "вчора";
  return `${days} дн. тому`;
}

export default function Dashboard({
  chats,
  models,
  modelsLoaded,
  sphereState,
  onOpenAssistant,
  onNewChat,
  onOpenChat,
}: DashboardProps) {
  const latestChat = chats[0];
  const recentChats = chats.slice(0, 5);
  const localAiReady = modelsLoaded && models.length > 0;

  return (
    <main className="sonne-dashboard">
      <section className="sonne-dashboard__hero">
        <div className="sonne-dashboard__hero-copy">
          <span className="sonne-eyebrow">YOUR PRIVATE WORKSPACE</span>
          <h1>Вітаю в Sonne.</h1>
          <p>Твій локальний AI-простір для думок, роботи та створення.</p>
          <div className="sonne-dashboard__hero-actions">
            <button className="sonne-button sonne-button--primary" type="button" onClick={onOpenAssistant}>
              <Icon name="assistant" size={17} /> Відкрити Assistant
            </button>
            <button className="sonne-button sonne-button--secondary" type="button" onClick={onNewChat}>
              <Icon name="plus" size={17} /> Новий чат
            </button>
          </div>
        </div>
        <div className="sonne-dashboard__sphere-wrap">
          <SonneSphere size="large" state={sphereState} />
          <span className="sonne-dashboard__sphere-caption">SONNE CORE</span>
        </div>
      </section>

      <section className="sonne-dashboard__quick-actions" aria-label="Швидкі дії">
        <button type="button" className="sonne-quick-action is-available" onClick={onOpenAssistant}>
          <span className="sonne-quick-action__icon"><Icon name="assistant" size={19}/></span>
          <span><strong>Assistant</strong><small>Поставити запитання</small></span>
          <Icon name="chevron-right" size={16}/>
        </button>
        <div className="sonne-quick-action is-coming" aria-disabled="true">
          <span className="sonne-quick-action__icon"><Icon name="code" size={19}/></span>
          <span><strong>Code Studio</strong><small>Готується</small></span>
        </div>
        <div className="sonne-quick-action is-coming" aria-disabled="true">
          <span className="sonne-quick-action__icon"><Icon name="image" size={19}/></span>
          <span><strong>Image Studio</strong><small>Готується</small></span>
        </div>
      </section>

      <section className="sonne-dashboard__grid">
        <article className="sonne-dashboard-card sonne-dashboard-card--continue">
          <div className="sonne-dashboard-card__heading">
            <div className="sonne-dashboard-card__title"><Icon name="clock" size={18}/><h2>Продовжити роботу</h2></div>
          </div>
          {latestChat ? (
            <button type="button" className="sonne-continue-card" onClick={() => onOpenChat(latestChat.id)}>
              <span className="sonne-continue-card__main">
                <strong>{latestChat.title || "Новий чат"}</strong>
                <small>Остання розмова · {formatRelativeTime(latestChat.updatedAt)}</small>
              </span>
              <span className="sonne-continue-card__arrow"><Icon name="arrow-up" size={17}/></span>
            </button>
          ) : (
            <div className="sonne-dashboard-empty">
              <p>Тут з'явиться остання відкрита розмова.</p>
              <button type="button" onClick={onNewChat}>Створити перший чат <Icon name="chevron-right" size={15}/></button>
            </div>
          )}
        </article>

        <article className="sonne-dashboard-card sonne-dashboard-card--models">
          <div className="sonne-dashboard-card__heading">
            <div className="sonne-dashboard-card__title"><Icon name="cpu" size={18}/><h2>Локальний AI</h2></div>
            <span className={`sonne-status-pill ${localAiReady ? "is-ready" : modelsLoaded ? "is-offline" : "is-loading"}`}>
              <span className="sonne-local-status__dot" />
              {localAiReady ? "Готовий" : modelsLoaded ? "Недоступний" : "Перевірка"}
            </span>
          </div>
          <div className="sonne-model-summary">
            <strong>{models.length}</strong>
            <span>{models.length === 1 ? "доступна модель" : "доступних моделей"}</span>
          </div>
          {models.length > 0 ? (
            <div className="sonne-model-tags">
              {models.slice(0, 3).map((model) => <span key={model}>{model}</span>)}
              {models.length > 3 && <span>+{models.length - 3}</span>}
            </div>
          ) : (
            <p className="sonne-dashboard-card__muted">Стан моделей оновиться після підключення локального runtime.</p>
          )}
        </article>

        <article className="sonne-dashboard-card sonne-dashboard-card--recent">
          <div className="sonne-dashboard-card__heading">
            <div className="sonne-dashboard-card__title"><Icon name="message" size={18}/><h2>Останні розмови</h2></div>
            <span className="sonne-dashboard-card__count">{chats.length}</span>
          </div>
          {recentChats.length > 0 ? (
            <div className="sonne-recent-list">
              {recentChats.map((chat) => (
                <button type="button" key={chat.id} onClick={() => onOpenChat(chat.id)}>
                  <span className="sonne-recent-list__icon"><Icon name="message" size={15}/></span>
                  <span className="sonne-recent-list__copy"><strong>{chat.title || "Новий чат"}</strong><small>{formatRelativeTime(chat.updatedAt)}</small></span>
                  <Icon name="chevron-right" size={15}/>
                </button>
              ))}
            </div>
          ) : (
            <div className="sonne-dashboard-empty"><p>Історія розмов поки порожня.</p></div>
          )}
        </article>

        <article className="sonne-dashboard-card sonne-dashboard-card--next">
          <div className="sonne-dashboard-card__heading">
            <div className="sonne-dashboard-card__title"><Icon name="sparkles" size={18}/><h2>Простір для наступного кроку</h2></div>
          </div>
          <p className="sonne-dashboard-card__muted">Проєкти, активні задачі та інші Studio з'являться тут після підключення відповідних модулів. Дані не підміняються демонстраційними записами.</p>
          <button className="sonne-text-action" type="button" onClick={onOpenAssistant}>Почати з Assistant <Icon name="chevron-right" size={15}/></button>
        </article>
      </section>
    </main>
  );
}
