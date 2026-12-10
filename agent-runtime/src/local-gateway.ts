import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { MastraModelGatewayInterface } from "@mastra/core/llm";
import type { HostBridge } from "./host-bridge.js";
import {
  LOCAL_GATEWAY_ID,
  OLLAMA_API_BASE_URL,
  getModelName,
} from "./config.js";

// Ollama's local OpenAI-compatible endpoint ignores this placeholder key.
// A non-empty value is required by OpenAI-compatible SDK clients.
const LOCAL_OLLAMA_API_KEY = "ollama";
const SCHEDULER_OWNER = "agent-runtime";
const DEFAULT_HEARTBEAT_INTERVAL_MS = 30_000;
// Renewal must finish well before the scheduler's 120-second lease expires.
const RENEW_TIMEOUT_MS = 30_000;

async function acquireAgentLease(
  hostBridge: HostBridge,
  signal: AbortSignal,
  heartbeatIntervalMs: number,
  renewTimeoutMs: number,
  priority: "interactive" | "agent" | "background",
  onLeaseLost: (error: unknown) => void,
): Promise<() => void> {
  if (signal.aborted) {
    throw signal.reason ?? new Error("Ollama request cancelled.");
  }

  const requestId = crypto.randomUUID();
  const acquire = hostBridge.request<string>("ollama_scheduler_acquire", {
    owner: SCHEDULER_OWNER,
    requestId,
    priority,
    timeoutMs: 170_000,
  });

  let abortListener: (() => void) | undefined;

  try {
    const token = await Promise.race([
      acquire,
      new Promise<never>((_, reject) => {
        abortListener = () => {
          void hostBridge.request("ollama_scheduler_cancel", {
            owner: SCHEDULER_OWNER,
            requestId,
          }).catch(() => undefined);
          reject(signal.reason ?? new Error("Ollama request cancelled."));
        };

        signal.addEventListener("abort", abortListener, { once: true });
        if (signal.aborted) abortListener();
      }),
    ]);

    let released = false;
    let renewing = false;
    let watchdog: ReturnType<typeof setTimeout> | undefined;

    const release = () => {
      if (released) return;
      released = true;
      renewing = false;
      clearInterval(heartbeat);
      if (watchdog) clearTimeout(watchdog);
      void hostBridge.request("ollama_scheduler_release", {
        owner: SCHEDULER_OWNER,
        token,
      }).catch((error: unknown) => {
        console.error("Ollama scheduler release failed:", error);
      });
    };

    const loseLease = (error: unknown) => {
      if (released) return;
      onLeaseLost(error);
      release();
    };

    const heartbeat = setInterval(() => {
      if (released || renewing) return;
      renewing = true;
      watchdog = setTimeout(() => loseLease(new Error("Ollama scheduler renewal timed out")), renewTimeoutMs);

      void hostBridge.request("ollama_scheduler_renew", {
        owner: SCHEDULER_OWNER,
        token,
      }).catch((error: unknown) => {
        loseLease(error);
      }).finally(() => {
        if (watchdog) clearTimeout(watchdog);
        watchdog = undefined;
        renewing = false;
      });
    }, heartbeatIntervalMs);

    return release;
  } catch (error) {
    void acquire.then((token) => hostBridge.request("ollama_scheduler_release", {
      owner: SCHEDULER_OWNER,
      token,
    })).catch(() => undefined);
    throw error;
  } finally {
    if (abortListener) {
      signal.removeEventListener("abort", abortListener);
    }
  }
}

export function createSchedulerFetch(
  hostBridge: HostBridge,
  heartbeatIntervalMs = DEFAULT_HEARTBEAT_INTERVAL_MS,
  renewTimeoutMs = RENEW_TIMEOUT_MS,
  priority: "interactive" | "agent" | "background" = "agent",
  onGranted?: () => void,
): typeof fetch {
  return async (input, init) => {
    const callerSignal = init?.signal
      ?? (input instanceof Request ? input.signal : undefined);
    const controller = new AbortController();

    let release: (() => void) | undefined;
    let activeReader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    let finishActiveStream: () => void = () => {};

    const forwardAbort = () => {
      controller.abort(
        callerSignal?.reason ?? new Error("Ollama request cancelled."),
      );
      if (activeReader) {
        void activeReader.cancel(controller.signal.reason).catch(() => undefined).finally(() => finishActiveStream());
      }
    };

    if (callerSignal?.aborted) {
      forwardAbort();
    } else {
      callerSignal?.addEventListener("abort", forwardAbort, { once: true });
    }

    const cleanupSignal = () => {
      callerSignal?.removeEventListener("abort", forwardAbort);
    };

    try {
      release = await acquireAgentLease(
        hostBridge,
        controller.signal,
        heartbeatIntervalMs,
        renewTimeoutMs,
        priority,
        (error) => {
          controller.abort(error);
          if (activeReader) {
            void activeReader.cancel(error).catch(() => undefined).finally(() => finishActiveStream());
          }
        },
      );

      controller.signal.throwIfAborted();
      onGranted?.();
      const response = await fetch(input, {
        ...init,
        redirect: "error",
        signal: controller.signal,
      });

      if (!response.body) {
        release();
        cleanupSignal();
        return response;
      }

      activeReader = response.body.getReader();
      let finished = false;

      const finish = () => {
        if (finished) return;
        finished = true;
        cleanupSignal();
        release?.();
      };

      finishActiveStream = finish;
      if (controller.signal.aborted) {
        await activeReader.cancel(controller.signal.reason);
        controller.signal.throwIfAborted();
      }

      const body = new ReadableStream<Uint8Array>({
        async pull(streamController) {
          try {
            const result = await activeReader!.read();
            if (result.done) {
              streamController.close();
              finish();
            } else {
              streamController.enqueue(result.value);
            }
          } catch (error) {
            streamController.error(error);
            finish();
          }
        },
        async cancel(reason) {
          try {
            await activeReader!.cancel(reason);
          } finally {
            finish();
          }
        },
      });

      return new Response(body, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    } catch (error) {
      cleanupSignal();
      release?.();
      throw error;
    }
  };
}

function createLocalModelGateway(hostBridge: HostBridge): MastraModelGatewayInterface {
  return {
    id: LOCAL_GATEWAY_ID,
    name: "Sonne Local Ollama",
    fetchProviders: async () => ({
      ollama: {
        name: "Local Ollama",
        models: [getModelName()],
        apiKeyEnvVar: [],
        gateway: LOCAL_GATEWAY_ID,
        url: OLLAMA_API_BASE_URL,
      },
    }),
    buildUrl: () => OLLAMA_API_BASE_URL,
    getApiKey: async () => LOCAL_OLLAMA_API_KEY,
    resolveLanguageModel: ({ modelId, providerId, apiKey }) =>
      createOpenAICompatible({
        name: providerId,
        apiKey: apiKey || LOCAL_OLLAMA_API_KEY,
        baseURL: OLLAMA_API_BASE_URL,
        fetch: createSchedulerFetch(hostBridge),
      }).chatModel(modelId),
  };
}

export function createLocalLanguageModel(modelId: string, hostBridge: HostBridge) {
  const model = modelId.trim();
  if (
    model.length === 0 ||
    model.length > 200 ||
    /[\r\n\0]/.test(model) ||
    /(?:[:\-])cloud$/i.test(model)
  ) {
    throw new Error("Invalid or cloud-backed local model.");
  }

  return createOpenAICompatible({
    name: "ollama",
    apiKey: LOCAL_OLLAMA_API_KEY,
    baseURL: OLLAMA_API_BASE_URL,
    fetch: createSchedulerFetch(hostBridge),
  }).chatModel(model);
}

export function getLocalGateway(hostBridge: HostBridge): MastraModelGatewayInterface {
  return createLocalModelGateway(hostBridge);
}

export function getLocalModelReference(): string {
  return LOCAL_GATEWAY_ID + "/ollama/" + getModelName();
}
