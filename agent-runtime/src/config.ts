import { resolve } from "node:path";

export const OLLAMA_API_BASE_URL = "http://127.0.0.1:11434/v1";
export const OLLAMA_TAGS_URL = "http://127.0.0.1:11434/api/tags";
export const LOCAL_GATEWAY_ID = "sonne-local";
export const DEFAULT_MODEL = "sonne-pro-ai:latest";

export function getModelName(env: NodeJS.ProcessEnv = process.env): string {
  const model = (env.SONNE_AGENT_MODEL ?? DEFAULT_MODEL).trim();
  if (
    model.length === 0 ||
    model.length > 200 ||
    /[\r\n\0]/.test(model)
  ) {
    throw new Error("SONNE_AGENT_MODEL is invalid.");
  }
  return model;
}

export function getDataDirectory(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.SONNE_AGENT_DATA_DIR?.trim();
  return resolve(configured && configured.length > 0 ? configured : ".data");
}

export function getMastraDatabaseUrl(dataDirectory: string): string {
  // Mastra runtime snapshots are kept separate from Sonne's authoritative sonne.db.
  // Tauri will pass its app-data subdirectory through SONNE_AGENT_DATA_DIR.
  const absolutePath = resolve(dataDirectory, "mastra-runtime.db");
  return `file:${absolutePath}`;
}
