import {
  Ollama,
  type AbortableAsyncIterator,
  type ChatRequest,
  type ChatResponse,
  type Fetch,
} from "ollama/browser";
import { getOllamaModelsToUnload } from "./ollamaLifecycle";

export type OllamaChatStream = AbortableAsyncIterator<ChatResponse>;

export type ActiveOllamaChatStream = {
  stream: OllamaChatStream;
  abort: () => void;
  dispose: () => void;
};

// All local Ollama calls share one FIFO lease. This prevents Vision, embeddings,
// and a large response model from competing for unified memory at the same time.
let ollamaOperationTail: Promise<void> = Promise.resolve();
let lastOllamaModel: string | null = null;
let interactiveOllamaWaiters = 0;
let activeInteractiveOllamaOperations = 0;
let backgroundOllamaOperationPendingOrActive = false;

async function acquireOllamaLease(signal?: AbortSignal): Promise<() => void> {
  const previous = ollamaOperationTail;
  let releaseCurrent!: () => void;
  const current = new Promise<void>((resolve) => {
    releaseCurrent = resolve;
  });
  ollamaOperationTail = previous.then(() => current);

  if (signal?.aborted) {
    void previous.then(() => releaseCurrent());
    throw new DOMException("Ollama operation cancelled", "AbortError");
  }

  if (signal) {
    let abortListener: (() => void) | undefined;
    const aborted = new Promise<"aborted">((resolve) => {
      abortListener = () => resolve("aborted");
      signal.addEventListener("abort", abortListener, { once: true });
    });
    const outcome = await Promise.race([
      previous.then(() => "ready" as const),
      aborted,
    ]);
    if (abortListener) signal.removeEventListener("abort", abortListener);
    if (outcome === "aborted" || signal.aborted) {
      void previous.then(() => releaseCurrent());
      throw new DOMException("Ollama operation cancelled", "AbortError");
    }
  } else {
    await previous;
  }

  let released = false;
  return () => {
    if (released) return;
    released = true;
    releaseCurrent();
  };
}

async function acquireInteractiveOllamaLease(signal?: AbortSignal): Promise<() => void> {
  interactiveOllamaWaiters += 1;
  let release: (() => void) | undefined;
  try {
    release = await acquireOllamaLease(signal);
    interactiveOllamaWaiters -= 1;
    activeInteractiveOllamaOperations += 1;
    let done = false;
    return () => {
      if (done) return;
      done = true;
      activeInteractiveOllamaOperations = Math.max(0, activeInteractiveOllamaOperations - 1);
      release?.();
    };
  } catch (error) {
    interactiveOllamaWaiters = Math.max(0, interactiveOllamaWaiters - 1);
    throw error;
  }
}

function hasInteractiveOllamaWork(): boolean {
  return interactiveOllamaWaiters > 0 || activeInteractiveOllamaOperations > 0;
}

function createAbortableFetch(
  signal: AbortSignal,
  registerCleanup: (cleanup: () => void) => void,
): Fetch {
  return async (input, init: RequestInit = {}) => {
    const controller = new AbortController();
    const sdkSignal = init.signal;
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;

      cleaned = true;
      signal.removeEventListener("abort", abort);
      sdkSignal?.removeEventListener("abort", abort);
    };
    const abort = () => {
      cleanup();
      controller.abort();
    };

    signal.addEventListener("abort", abort, { once: true });
    sdkSignal?.addEventListener("abort", abort, { once: true });
    registerCleanup(cleanup);

    if (signal.aborted || sdkSignal?.aborted) {
      abort();
    }

    try {
      return await fetch(input, { ...init, signal: controller.signal });
    } catch (error) {
      cleanup();
      throw error;
    }
  };
}

async function requestOllamaModelUnload(host: string, model: string): Promise<void> {
  const response = await fetch(`${host}/api/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model, prompt: "", stream: false, keep_alive: 0 }),
  });
  if (!response.ok) {
    throw new Error(`Не вдалося звільнити модель ${model}: HTTP ${response.status}`);
  }
  await response.json().catch(() => undefined);
}

async function unloadPreviousOllamaModel(host: string, nextModel: string): Promise<void> {
  if (!lastOllamaModel || lastOllamaModel === nextModel) return;
  const previousModel = lastOllamaModel;
  try {
    await requestOllamaModelUnload(host, previousModel);
    lastOllamaModel = null;
  } catch (error) {
    console.warn(`[Sonne Ollama] Не вдалося звільнити попередню модель ${previousModel}:`, error);
  }
}

export async function createChatStream(
  host: string,
  request: ChatRequest & { stream: true },
  signal: AbortSignal,
  unloadModelsBefore: string[] = [],
): Promise<ActiveOllamaChatStream> {
  const releaseLease = await acquireInteractiveOllamaLease(signal);
  const cleanups: Array<() => void> = [];
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    while (cleanups.length > 0) {
      cleanups.pop()?.();
    }
    releaseLease();
  };
  const client = new Ollama({
    host,
    fetch: createAbortableFetch(signal, (cleanup) => cleanups.push(cleanup)),
  });

  try {
    const requestedModel = request.model;
    const modelsToUnload = getOllamaModelsToUnload(
      lastOllamaModel,
      requestedModel,
      unloadModelsBefore,
    );
    for (const model of modelsToUnload) {
      try {
        await requestOllamaModelUnload(host, model);
        if (lastOllamaModel === model) lastOllamaModel = null;
      } catch (error) {
        console.warn(`[Sonne Ollama] Не вдалося звільнити ${model} перед запитом:`, error);
      }
    }
    lastOllamaModel = requestedModel;
    const stream = await client.chat(request);

    return {
      stream,
      abort: () => {
        stream.abort();
        dispose();
      },
      dispose,
    };
  } catch (error) {
    dispose();
    throw error;
  }
}

export const VISION_PROMPT_VERSION = 2;

export const VISION_CONFIG = {
  // Resource limits are byte-based, not image-count-based. Every eligible
  // asset can be considered until the document aggregate budget is reached.
  backgroundMaxBytes: 64 * 1024 * 1024,
  maxAssetBytes: 16 * 1024 * 1024,
  descriptionMaxTokens: 384,
} as const;

export async function createVisionDescription(
  host: string,
  image: Uint8Array,
  signal?: AbortSignal,
): Promise<string> {
  const releaseLease = await acquireInteractiveOllamaLease(signal);
  const cleanups: Array<() => void> = [];
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    while (cleanups.length > 0) cleanups.pop()?.();
    releaseLease();
  };
  const client = new Ollama({
    host,
    ...(signal
      ? { fetch: createAbortableFetch(signal, (cleanup) => cleanups.push(cleanup)) }
      : {}),
  });

  try {
    await unloadPreviousOllamaModel(host, "sonne-gemma:latest");
    lastOllamaModel = "sonne-gemma:latest";
    const response = await client.chat({
      model: "sonne-gemma:latest",
      stream: false,
      keep_alive: "5m",
      messages: [{
        role: "user",
        content:
          "Опиши лише те, що достовірно видно на зображенні. Не вигадуй даних, " +
          "не роби припущень про причини, наслідки чи призначення зображення і " +
          "не прив'язуй його до розділів документа. Для графіків і таблиць " +
          "передай назви осей, одиниці, легенду та числові значення лише якщо " +
          "їх можна чітко прочитати; нерозбірливе познач як невідоме. Для схем " +
          "опиши тільки видимі підписи та зв'язки. Відповідай українською стисло " +
          "у форматі: Тип зображення; Видимий текст; Структура й дані; " +
          "Невизначеність. Не домислюй відсутні деталі.",
        images: [image],
      }],
      options: { temperature: 0, num_predict: VISION_CONFIG.descriptionMaxTokens },
    });
    return response.message.content.trim();
  } finally {
    dispose();
  }
}

export async function unloadOllamaModel(
  host: string,
  model: string,
): Promise<void> {
  const releaseLease = await acquireInteractiveOllamaLease();
  try {
    await requestOllamaModelUnload(host, model);
    if (lastOllamaModel === model) lastOllamaModel = null;
  } finally {
    releaseLease();
  }
}

export const OLLAMA_HOST = "http://127.0.0.1:11434";

export async function createEmbeddings(
  host: string,
  input: string[],
  signal?: AbortSignal,
): Promise<number[][]> {
  if (input.length === 0) return [];

  const releaseLease = await acquireInteractiveOllamaLease(signal);
  const cleanups: Array<() => void> = [];
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    while (cleanups.length > 0) cleanups.pop()?.();
    releaseLease();
  };
  const client = new Ollama({
    host,
    ...(signal
      ? { fetch: createAbortableFetch(signal, (cleanup) => cleanups.push(cleanup)) }
      : {}),
  });

  try {
    await unloadPreviousOllamaModel(host, "nomic-embed-text:latest");
    lastOllamaModel = "nomic-embed-text:latest";
    const response = await client.embed({
      model: "nomic-embed-text:latest",
      input,
      truncate: false,
    });
    return response.embeddings;
  } finally {
    dispose();
  }
}

/**
 * One bounded background embedding batch. Returns null when an interactive
 * chat/Vision/query request is active or queued; the caller should yield and
 * retry later. It never changes the FIFO queue ordering or pre-enqueues batches.
 */
async function acquireBackgroundOllamaLease(): Promise<(() => void) | null> {
  if (hasInteractiveOllamaWork() || backgroundOllamaOperationPendingOrActive) return null;
  backgroundOllamaOperationPendingOrActive = true;
  try {
    if (hasInteractiveOllamaWork()) {
      backgroundOllamaOperationPendingOrActive = false;
      return null;
    }
    const release = await acquireOllamaLease();
    if (hasInteractiveOllamaWork()) {
      release();
      backgroundOllamaOperationPendingOrActive = false;
      return null;
    }
    return () => {
      release();
      backgroundOllamaOperationPendingOrActive = false;
    };
  } catch (error) {
    backgroundOllamaOperationPendingOrActive = false;
    throw error;
  }
}

/** Low-priority Vision. It yields whenever an interactive Ollama operation is queued. */
export async function createBackgroundVisionDescription(
  host: string,
  image: Uint8Array,
): Promise<string | null> {
  if (image.byteLength === 0 || image.byteLength > VISION_CONFIG.maxAssetBytes) return null;
  const releaseLease = await acquireBackgroundOllamaLease();
  if (!releaseLease) return null;
  try {
    const client = new Ollama({ host });
    await unloadPreviousOllamaModel(host, "sonne-gemma:latest");
    lastOllamaModel = "sonne-gemma:latest";
    const response = await client.chat({
      model: "sonne-gemma:latest",
      stream: false,
      keep_alive: "5m",
      messages: [{
        role: "user",
        content:
          "Опиши лише те, що достовірно видно на зображенні. Не вигадуй даних, " +
          "не роби припущень про причини, наслідки чи призначення зображення. " +
          "Для графіків і таблиць передай читабельні назви осей, одиниці, легенду " +
          "й числові значення; для схем — видимі підписи та зв'язки. " +
          "Нерозбірливе познач як невідоме. Відповідай українською.",
        images: [image],
      }],
      options: { temperature: 0, num_predict: VISION_CONFIG.descriptionMaxTokens },
    });
    const terminal = response as typeof response & {
      done_reason?: string;
      eval_count?: number;
    };
    if (terminal.done_reason === "length" ||
        (typeof terminal.eval_count === "number" &&
         terminal.eval_count >= VISION_CONFIG.descriptionMaxTokens)) {
      throw new Error("Ollama обрізала опис зображення через ліміт виходу.");
    }
    return response.message.content.trim() || null;
  } finally {
    releaseLease();
  }
}

export async function createBackgroundEmbeddings(
  host: string,
  input: string[],
): Promise<number[][] | null> {
  if (input.length === 0) return [];
  if (hasInteractiveOllamaWork() || backgroundOllamaOperationPendingOrActive) return null;

  // Only one background batch may be queued or active globally. This prevents
  // several documents from placing a backlog ahead of a newly arriving chat.
  backgroundOllamaOperationPendingOrActive = true;
  let releaseLease: (() => void) | undefined;
  try {
    if (hasInteractiveOllamaWork()) return null;
    releaseLease = await acquireOllamaLease();
    if (hasInteractiveOllamaWork()) return null;

    const client = new Ollama({ host });
    await unloadPreviousOllamaModel(host, "nomic-embed-text:latest");
    lastOllamaModel = "nomic-embed-text:latest";
    const response = await client.embed({
      model: "nomic-embed-text:latest",
      input,
      truncate: false,
    });
    return response.embeddings;
  } finally {
    releaseLease?.();
    backgroundOllamaOperationPendingOrActive = false;
  }
}

