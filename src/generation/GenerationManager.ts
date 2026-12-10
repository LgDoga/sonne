/**
 * Owns interactive generation lifecycles independently from the currently
 * visible conversation. UI components may subscribe/unsubscribe without
 * cancelling work that belongs to another chat.
 */

export type GenerationStatus =
  | "preparing"
  | "running"
  | "cancelling"
  | "completed"
  | "cancelled"
  | "failed";

export type GenerationMessagePatch = {
  content?: string;
  timestamp?: string;
  durationSec?: string;
  visionProgress?: string;
  includeInHistory?: boolean;
};

export type GenerationModelActivity = {
  model: string;
  profile: string;
  backend: string;
  thinking: boolean;
};

export type GenerationSessionSnapshot = {
  taskId: string;
  chatId: string;
  uiId: number;
  status: GenerationStatus;
  createdAt: number;
  updatedAt: number;
  messagePatch: GenerationMessagePatch;
  modelActivity: GenerationModelActivity | null;
  error?: string;
};

type InternalSession = GenerationSessionSnapshot & {
  controller: AbortController | null;
  cancelled: boolean;
};

export type GenerationEvent = {
  type: "registered" | "updated" | "finished";
  session: GenerationSessionSnapshot;
};

export type RegisterGenerationInput = {
  taskId: string;
  chatId: string;
  uiId: number;
  controller: AbortController;
  modelActivity: GenerationModelActivity | null;
};

export type GenerationHandle = {
  taskId: string;
  signal: AbortSignal;
  readonly cancelled: boolean;
};

const ACTIVE_STATUSES = new Set<GenerationStatus>([
  "preparing",
  "running",
  "cancelling",
]);
const MAX_RETAINED_SESSIONS = 100;
const MAX_RETAINED_TERMINAL_SESSIONS = 32;
const MAX_RETAINED_SNAPSHOT_CHARS = 8 * 1024 * 1024;
const MAX_SESSION_CONTENT_CHARS = 1024 * 1024;

function snapshot(session: InternalSession): GenerationSessionSnapshot {
  return {
    taskId: session.taskId,
    chatId: session.chatId,
    uiId: session.uiId,
    status: session.status,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    messagePatch: { ...session.messagePatch },
    modelActivity: session.modelActivity ? { ...session.modelActivity } : null,
    ...(session.error ? { error: session.error } : {}),
  };
}

export class GenerationManager {
  private readonly sessions = new Map<string, InternalSession>();
  private readonly listeners = new Set<(event: GenerationEvent) => void>();

  register(input: RegisterGenerationInput): GenerationHandle {
    if (!input.taskId.trim() || !input.chatId.trim()) {
      throw new Error("Generation requires non-empty taskId and chatId.");
    }
    if (this.sessions.has(input.taskId)) {
      throw new Error(`Generation task already exists: ${input.taskId}`);
    }
    if (input.controller.signal.aborted) {
      throw new DOMException("Операцію скасовано", "AbortError");
    }

    const now = Date.now();
    const session: InternalSession = {
      taskId: input.taskId,
      chatId: input.chatId,
      uiId: input.uiId,
      status: "preparing",
      createdAt: now,
      updatedAt: now,
      messagePatch: {},
      modelActivity: input.modelActivity,
      controller: input.controller,
      cancelled: false,
    };
    this.sessions.set(input.taskId, session);
    this.prune();
    this.emit("registered", session);

    const manager = this;
    return {
      taskId: input.taskId,
      signal: input.controller.signal,
      get cancelled() {
        return manager.sessions.get(input.taskId)?.cancelled ?? input.controller.signal.aborted;
      },
    };
  }

  markRunning(taskId: string): void {
    const session = this.requireActive(taskId);
    if (session.status === "cancelling") return;
    session.status = "running";
    this.touchAndEmit("updated", session);
  }

  patchMessage(taskId: string, patch: GenerationMessagePatch): void {
    const session = this.sessions.get(taskId);
    if (!session) return;
    const safePatch = patch.content !== undefined && patch.content.length > MAX_SESSION_CONTENT_CHARS
      ? { ...patch, content: patch.content.slice(0, MAX_SESSION_CONTENT_CHARS) }
      : patch;
    session.messagePatch = { ...session.messagePatch, ...safePatch };
    this.touchAndEmit("updated", session);
    this.prune();
  }

  cancel(taskId: string, reason = "user"): boolean {
    const session = this.sessions.get(taskId);
    if (!session || !ACTIVE_STATUSES.has(session.status) || session.cancelled) return false;
    session.cancelled = true;
    session.status = "cancelling";
    session.error = reason;
    this.touchAndEmit("updated", session);
    session.controller?.abort(reason);
    return true;
  }

  cancelLatestForChat(chatId: string): boolean {
    const session = this.getLatestActiveForChat(chatId);
    return session ? this.cancel(session.taskId) : false;
  }

  finish(taskId: string, status: "completed" | "cancelled" | "failed", error?: string): void {
    const session = this.sessions.get(taskId);
    if (!session || !ACTIVE_STATUSES.has(session.status)) return;
    session.status = session.cancelled ? "cancelled" : status;
    if (error) session.error = error;
    session.controller = null;
    this.touchAndEmit("finished", session);
    this.prune();
  }

  hasActiveForChat(chatId: string): boolean {
    return [...this.sessions.values()].some(
      session => session.chatId === chatId && ACTIVE_STATUSES.has(session.status),
    );
  }

  getLatestActiveForChat(chatId: string): GenerationSessionSnapshot | null {
    const session = [...this.sessions.values()]
      .filter(item => item.chatId === chatId && ACTIVE_STATUSES.has(item.status))
      .sort((a, b) => b.createdAt - a.createdAt)[0];
    return session ? snapshot(session) : null;
  }

  getMessagePatches(chatId: string): GenerationSessionSnapshot[] {
    return [...this.sessions.values()]
      .filter(session => session.chatId === chatId && Object.keys(session.messagePatch).length > 0)
      .sort((a, b) => a.createdAt - b.createdAt)
      .map(snapshot);
  }

  subscribe(listener: (event: GenerationEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private requireActive(taskId: string): InternalSession {
    const session = this.sessions.get(taskId);
    if (!session || !ACTIVE_STATUSES.has(session.status)) {
      throw new Error(`Active generation not found: ${taskId}`);
    }
    return session;
  }

  private touchAndEmit(type: GenerationEvent["type"], session: InternalSession): void {
    session.updatedAt = Date.now();
    this.emit(type, session);
  }

  private emit(type: GenerationEvent["type"], session: InternalSession): void {
    const event = { type, session: snapshot(session) } satisfies GenerationEvent;
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (error) {
        // A view subscriber must never interrupt generation orchestration.
        console.error("[Sonne GenerationManager] subscriber failed", error);
      }
    }
  }

  private prune(): void {
    const terminal = [...this.sessions.values()]
      .filter(session => !ACTIVE_STATUSES.has(session.status))
      .sort((a, b) => a.updatedAt - b.updatedAt);
    let retainedChars = [...this.sessions.values()].reduce(
      (total, session) => total + (session.messagePatch.content?.length ?? 0),
      0,
    );

    while (
      terminal.length > 0 &&
      (this.sessions.size > MAX_RETAINED_SESSIONS ||
        terminal.length > MAX_RETAINED_TERMINAL_SESSIONS ||
        retainedChars > MAX_RETAINED_SNAPSHOT_CHARS)
    ) {
      const oldest = terminal.shift();
      if (!oldest) break;
      retainedChars -= oldest.messagePatch.content?.length ?? 0;
      this.sessions.delete(oldest.taskId);
    }
  }
}

/** Shared app-lifetime registry; React view lifetimes do not own sessions. */
export const generationManager = new GenerationManager();
