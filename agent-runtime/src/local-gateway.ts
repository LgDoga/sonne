import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { MastraModelGatewayInterface } from "@mastra/core/llm";
import {
  LOCAL_GATEWAY_ID,
  OLLAMA_API_BASE_URL,
  getModelName,
} from "./config.js";

// Ollama's local OpenAI-compatible endpoint ignores this placeholder key.
// A non-empty value is required by OpenAI-compatible SDK clients.
const LOCAL_OLLAMA_API_KEY = "ollama";

const localModelGateway: MastraModelGatewayInterface = {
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
    }).chatModel(modelId),
};

export function createLocalLanguageModel(modelId: string) {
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
  }).chatModel(model);
}

export function getLocalGateway(): MastraModelGatewayInterface {
  return localModelGateway;
}

export function getLocalModelReference(): string {
  return LOCAL_GATEWAY_ID + "/ollama/" + getModelName();
}
