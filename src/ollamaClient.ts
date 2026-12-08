import {
  Ollama,
  type AbortableAsyncIterator,
  type ChatRequest,
  type ChatResponse,
  type Fetch,
} from "ollama/browser";
import { invoke } from "@tauri-apps/api/core";
import { getOllamaModelsToUnload } from "./ollamaLifecycle";

export type OllamaChatStream = AbortableAsyncIterator<ChatResponse>;

export type ActiveOllamaChatStream = {
  stream: OllamaChatStream;
  abort: () => void;
  dispose: () => void;
};

export function createOperationTimeout(
  parentSignal: AbortSignal | undefined,
  timeoutMs: number,
  message: string,
) {
  const controller = new AbortController();
  let timedOut = false;
  const forwardAbort = () => {
    controller.abort(parentSignal?.reason ?? new DOMException("Operation cancelled", "AbortError"));
  };
  if (parentSignal?.aborted) {
    forwardAbort();
  } else {
    parentSignal?.addEventListener("abort", forwardAbort, { once: true });
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error(message));
  }, timeoutMs);
  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    dispose: () => {
      clearTimeout(timer);
      parentSignal?.removeEventListener("abort", forwardAbort);
    },
  };
}

type OllamaPriority = "interactive" | "agent" | "background";
const OLLAMA_SCHEDULER_OWNER = "frontend-" + crypto.randomUUID();
// 30 seconds to renew after the 30-second heartbeat, below the 120-second TTL.
const RENEW_TIMEOUT_MS = 30_000;

async function acquireSharedOllamaLease(
  priority: OllamaPriority,
  signal?: AbortSignal,
  timeoutMs = 180_000,
): Promise<{ signal: AbortSignal; release: () => void }> {
  if (signal?.aborted) throw new DOMException("Ollama operation cancelled", "AbortError");
  const requestId = crypto.randomUUID();
  let abortListener: (() => void) | undefined;
  const acquire = invoke<string>("ollama_scheduler_acquire", {
    args: { owner: OLLAMA_SCHEDULER_OWNER, requestId, priority, timeoutMs },
  });
  try {
    const token = signal
      ? await Promise.race([
          acquire,
          new Promise<never>((_, reject) => {
            abortListener = () => {
              void invoke("ollama_scheduler_cancel", { owner: OLLAMA_SCHEDULER_OWNER, requestId })
                .catch(() => undefined);
              reject(new DOMException("Ollama operation cancelled", "AbortError"));
            };
            signal.addEventListener("abort", abortListener, { once: true });
            if (signal.aborted) abortListener();
          }),
        ])
      : await acquire;
    let released = false;
    let renewing = false;
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    const controller = new AbortController();
    const forwardAbort = () => controller.abort(signal?.reason);
    signal?.addEventListener("abort", forwardAbort, { once: true });
    if (signal?.aborted) forwardAbort();
    const release = () => {
      if (released) return;
      released = true;
      clearInterval(heartbeat);
      if (watchdog) clearTimeout(watchdog);
      signal?.removeEventListener("abort", forwardAbort);
      void invoke("ollama_scheduler_release", { owner: OLLAMA_SCHEDULER_OWNER, token })
        .catch((error) => console.error("[Sonne Ollama] Scheduler lease release failed:", error));
    };
    const loseLease = (error: unknown) => {
      if (released) return;
      controller.abort(error);
      release();
    };
    const heartbeat = setInterval(() => {
      if (released || renewing) return;
      renewing = true;
      watchdog = setTimeout(() => loseLease(new Error("Ollama scheduler renewal timed out")), RENEW_TIMEOUT_MS);
      void invoke("ollama_scheduler_renew", { owner: OLLAMA_SCHEDULER_OWNER, token })
        .catch(loseLease)
        .finally(() => {
          if (watchdog) clearTimeout(watchdog);
          watchdog = undefined;
          renewing = false;
        });
    }, 30_000);
    return { signal: controller.signal, release };
  } catch (error) {
    void acquire.then((token) => invoke("ollama_scheduler_release", {
      owner: OLLAMA_SCHEDULER_OWNER, token,
    })).catch(() => undefined);
    throw error;
  } finally {
    if (abortListener) signal?.removeEventListener("abort", abortListener);
  }
}

// All local Ollama calls share one FIFO lease. This prevents Vision, embeddings,
// and a large response model from competing for unified memory at the same time.
let ollamaOperationTail: Promise<void> = Promise.resolve();
let lastOllamaModel: string | null = null;
let interactiveOllamaWaiters = 0;
let activeInteractiveOllamaOperations = 0;
let interactiveOllamaSessionReservations = 0;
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

export function reserveInteractiveOllamaSession(): () => void {
  interactiveOllamaSessionReservations += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    interactiveOllamaSessionReservations = Math.max(0, interactiveOllamaSessionReservations - 1);
  };
}

function hasInteractiveOllamaWork(): boolean {
  return interactiveOllamaWaiters > 0 ||
    activeInteractiveOllamaOperations > 0 ||
    interactiveOllamaSessionReservations > 0;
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

async function requestOllamaModelUnload(host: string, model: string, signal?: AbortSignal): Promise<void> {
  const response = await fetch(`${host}/api/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model, prompt: "", stream: false, keep_alive: 0 }),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    throw new Error(`Не вдалося звільнити модель ${model}: HTTP ${response.status}`);
  }
  await response.json().catch(() => undefined);
}

async function unloadPreviousOllamaModel(host: string, nextModel: string, signal: AbortSignal): Promise<void> {
  if (!lastOllamaModel || lastOllamaModel === nextModel) return;
  const previousModel = lastOllamaModel;
  try {
    await requestOllamaModelUnload(host, previousModel, signal);
    lastOllamaModel = null;
  } catch (error) {
    if (signal.aborted) throw error;
    console.warn(`[Sonne Ollama] Не вдалося звільнити попередню модель ${previousModel}:`, error);
  }
}

export async function createChatStream(
  host: string,
  request: ChatRequest & { stream: true },
  signal: AbortSignal,
  unloadModelsBefore: string[] = [],
): Promise<ActiveOllamaChatStream> {
  const releaseSharedLease = await acquireSharedOllamaLease("interactive", signal);
  let releaseLease: (() => void) | undefined;
  try { releaseLease = await acquireInteractiveOllamaLease(releaseSharedLease.signal); }
  catch (error) { releaseSharedLease.release(); throw error; }
  const cleanups: Array<() => void> = [];
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    while (cleanups.length > 0) {
      cleanups.pop()?.();
    }
    releaseLease?.();
    releaseSharedLease.release();
  };
  const client = new Ollama({
    host,
    fetch: createAbortableFetch(releaseSharedLease.signal, (cleanup) => cleanups.push(cleanup)),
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
        await requestOllamaModelUnload(host, model, releaseSharedLease.signal);
        if (lastOllamaModel === model) lastOllamaModel = null;
      } catch (error) {
        if (releaseSharedLease.signal.aborted) throw error;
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
  maxAssetBytes: 16 * 1024 * 1024,
  descriptionMaxTokens: 384,
} as const;

export async function createVisionDescription(
  host: string,
  image: Uint8Array,
  signal?: AbortSignal,
): Promise<string> {
  const operationTimeout = createOperationTimeout(
    signal,
    120_000,
    "Vision model request timed out after 120 seconds.",
  );
  const cleanups: Array<() => void> = [];
  let releaseLease: Awaited<ReturnType<typeof acquireSharedOllamaLease>> | null = null;
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    while (cleanups.length > 0) cleanups.pop()?.();
    releaseLease?.release();
  };

  try {
    releaseLease = await acquireSharedOllamaLease("interactive", operationTimeout.signal);
    const client = new Ollama({
      host,
      fetch: createAbortableFetch(releaseLease.signal, (cleanup) => cleanups.push(cleanup)),
    });
    await unloadPreviousOllamaModel(host, "sonne-gemma:latest", releaseLease.signal);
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
  } catch (error) {
    if (operationTimeout.didTimeout()) {
      throw new Error("Vision model request timed out after 120 seconds.");
    }
    throw error;
  } finally {
    operationTimeout.dispose();
    dispose();
  }
}

export async function unloadOllamaModel(
  host: string,
  model: string,
): Promise<void> {
  const releaseLease = await acquireSharedOllamaLease("interactive");
  try {
    await requestOllamaModelUnload(host, model, releaseLease.signal);
    if (lastOllamaModel === model) lastOllamaModel = null;
  } finally {
    releaseLease.release();
  }
}

export const OLLAMA_HOST = "http://127.0.0.1:11434";

export async function createEmbeddings(
  host: string,
  input: string[],
  signal?: AbortSignal,
): Promise<number[][]> {
  if (input.length === 0) return [];

  const operationTimeout = createOperationTimeout(
    signal,
    60_000,
    "Ollama embedding request timed out after 60 seconds.",
  );
  const cleanups: Array<() => void> = [];
  let releaseLease: Awaited<ReturnType<typeof acquireSharedOllamaLease>> | null = null;
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    while (cleanups.length > 0) cleanups.pop()?.();
    releaseLease?.release();
  };

  try {
    releaseLease = await acquireSharedOllamaLease("interactive", operationTimeout.signal);
    const client = new Ollama({
      host,
      fetch: createAbortableFetch(releaseLease.signal, (cleanup) => cleanups.push(cleanup)),
    });
    await unloadPreviousOllamaModel(host, "nomic-embed-text:latest", releaseLease.signal);
    lastOllamaModel = "nomic-embed-text:latest";
    const response = await client.embed({
      model: "nomic-embed-text:latest",
      input,
      truncate: false,
    });
    return response.embeddings;
  } catch (error) {
    if (operationTimeout.didTimeout()) {
      throw new Error("Ollama embedding request timed out after 60 seconds.");
    }
    throw error;
  } finally {
    operationTimeout.dispose();
    dispose();
  }
}

/**
 * One bounded background embedding batch. Returns null when an interactive
 * chat/Vision/query request is active or queued; the caller should yield and
 * retry later. It never changes the FIFO queue ordering or pre-enqueues batches.
 */
export async function createBackgroundEmbeddings(
  host: string,
  input: string[],
): Promise<number[][] | null> {
  if (input.length === 0) return [];
  if (hasInteractiveOllamaWork() || backgroundOllamaOperationPendingOrActive) return null;

  // Only one background batch may be queued or active globally. A user turn
  // reserves priority across gaps between its individual model requests.
  backgroundOllamaOperationPendingOrActive = true;
  const operationTimeout = createOperationTimeout(
    undefined,
    60_000,
    "Background embedding request timed out after 60 seconds.",
  );
  const cleanups: Array<() => void> = [];
  let releaseLease: Awaited<ReturnType<typeof acquireSharedOllamaLease>> | undefined;

  try {
    if (hasInteractiveOllamaWork()) return null;
    releaseLease = await acquireSharedOllamaLease("background", operationTimeout.signal);
    if (hasInteractiveOllamaWork()) return null;

    const client = new Ollama({
      host,
      fetch: createAbortableFetch(
        releaseLease.signal,
        (cleanup) => cleanups.push(cleanup),
      ),
    });
    await unloadPreviousOllamaModel(host, "nomic-embed-text:latest", releaseLease.signal);
    lastOllamaModel = "nomic-embed-text:latest";
    const response = await client.embed({
      model: "nomic-embed-text:latest",
      input,
      truncate: false,
    });
    return response.embeddings;
  } catch (error) {
    if (operationTimeout.didTimeout()) {
      throw new Error("Background embedding request timed out after 60 seconds.");
    }
    throw error;
  } finally {
    while (cleanups.length > 0) cleanups.pop()?.();
    operationTimeout.dispose();
    releaseLease?.release();
    backgroundOllamaOperationPendingOrActive = false;
  }
}
