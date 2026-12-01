import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { MastraModelGatewayInterface } from "@mastra/core/llm";
import {
  LOCAL_GATEWAY_ID,
  OLLAMA_API_BASE_URL,
  getModelName,
} from "./config.js";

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
  getApiKey: async () => "",
  resolveLanguageModel: ({ modelId, providerId, apiKey }) =>
    createOpenAICompatible({
      name: providerId,
      apiKey: apiKey ?? "",
      baseURL: OLLAMA_API_BASE_URL,
    }).chatModel(modelId),
};

export function getLocalGateway(): MastraModelGatewayInterface {
  return localModelGateway;
}

export function getLocalModelReference(): string {
  return `${LOCAL_GATEWAY_ID}/ollama/${getModelName()}`;
}
