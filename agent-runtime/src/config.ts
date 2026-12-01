import { resolve } from "node:path";

export const OLLAMA_API_BASE_URL = "http://127.0.0.1:11434/v1";
export const OLLAMA_TAGS_URL = "http://127.0.0.1:11434/api/tags";
export const LOCAL_GATEWAY_ID = "sonne-local";
export const DEFAULT_MODEL = "sonne-pro-ai:latest";

export function getModelName(env: NodeJS.ProcessEnv = process.env): string {
  const model = (env.SONNE_AGENT_MODEL ?? DEFAULT_MODEL).trim();
  if (model.length === 0 || model.length > 200 || /[\r\n\0]/.test(model)) {
    throw new Error("SONNE_AGENT_MODEL is invalid.");
  }

  // Ollama may expose cloud-backed models through its local server. Sonne's
  // runtime is local-only, so cloud tags are rejected even on loopback.
  if (/(?:[:\-])cloud$/i.test(model)) {
    throw new Error("Cloud-backed Ollama models are disabled; select an installed local model.");
  }

  return model;
}

export function getDataDirectory(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.SONNE_AGENT_DATA_DIR?.trim();
  return resolve(configured && configured.length > 0 ? configured : ".data");
}

export function getMastraDatabaseUrl(dataDirectory: string): string {
  // Mastra stores workflow snapshots; Rust/SQLite remains authoritative for
  // Sonne tasks, document evidence, coverage, and source records.
  const absolutePath = resolve(dataDirectory, "mastra-runtime.db");
  return "file:" + absolutePath;
}
