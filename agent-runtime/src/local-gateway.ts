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

async function acquireAgentLease(hostBridge: HostBridge, signal?: AbortSignal): Promise<() => void> {
  if (signal?.aborted) throw signal.reason ?? new Error("Ollama request cancelled.");
  const requestId = crypto.randomUUID();
  const acquire = hostBridge.request<string>("ollama_scheduler_acquire", {
    owner: SCHEDULER_OWNER, requestId, priority: "agent", timeoutMs: 170_000,
  });
  let abortListener: (() => void) | undefined;
  try {
    const token = signal ? await Promise.race([
      acquire,
      new Promise<never>((_, reject) => {
        abortListener = () => {
          void hostBridge.request("ollama_scheduler_cancel", {
            owner: SCHEDULER_OWNER, requestId,
          }).catch(() => undefined);
          reject(signal.reason ?? new Error("Ollama request cancelled."));
        };
        signal.addEventListener("abort", abortListener, { once: true });
        if (signal.aborted) abortListener();
      }),
    ]) : await acquire;
    let released = false;
    const heartbeat = setInterval(() => {
      void hostBridge.request("ollama_scheduler_renew", {
        owner: SCHEDULER_OWNER, token,
      }).catch((error: unknown) => console.error("Ollama scheduler lease renewal failed:", error));
    }, 30_000);
    return () => {
      if (released) return;
      released = true;
      clearInterval(heartbeat);
      void hostBridge.request("ollama_scheduler_release", {
        owner: SCHEDULER_OWNER, token,
      }).catch((error: unknown) => console.error("Ollama scheduler release failed:", error));
    };
  } catch (error) {
    void acquire.then((token) => hostBridge.request("ollama_scheduler_release", {
      owner: SCHEDULER_OWNER, token,
    })).catch(() => undefined);
    throw error;
  } finally {
    if (abortListener) signal?.removeEventListener("abort", abortListener);
  }
}

export function createSchedulerFetch(hostBridge: HostBridge): typeof fetch {
  return async (input, init) => {
    const signal = init?.signal ?? undefined;
    const release = await acquireAgentLease(hostBridge, signal);
    try {
      const response = await fetch(input, init);
      if (!response.body) {
        release();
        return response;
      }
      const reader = response.body.getReader();
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        release();
      };
      const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            const result = await reader.read();
            if (result.done) {
              controller.close();
              finish();
            } else {
              controller.enqueue(result.value);
            }
          } catch (error) {
            controller.error(error);
            finish();
          }
        },
        async cancel(reason) {
          try { await reader.cancel(reason); } finally { finish(); }
        },
      });
      return new Response(body, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    } catch (error) {
      release();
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
