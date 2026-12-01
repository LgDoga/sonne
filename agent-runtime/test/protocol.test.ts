import test from "node:test";
import assert from "node:assert/strict";
import { RuntimeCommandSchema, parseRuntimeCommand } from "../src/protocol.js";
import {
  OLLAMA_API_BASE_URL,
  OLLAMA_TAGS_URL,
  getMastraDatabaseUrl,
  getModelName,
} from "../src/config.js";

test("parses supported health and workflow commands", () => {
  assert.equal(parseRuntimeCommand('{"id":"1","method":"health"}').method, "health");
  assert.equal(
    parseRuntimeCommand(
      '{"id":"2","method":"workflow.start","params":{"taskId":"task-2"}}',
    ).method,
    "workflow.start",
  );
});

test("rejects unknown commands and malformed task identities", () => {
  assert.equal(
    RuntimeCommandSchema.safeParse({ id: "1", method: "filesystem.delete-all" }).success,
    false,
  );
  assert.equal(
    RuntimeCommandSchema.safeParse({
      id: "2",
      method: "workflow.start",
      params: { taskId: "" },
    }).success,
    false,
  );
});

test("rejects oversized IPC input before JSON parsing", () => {
  assert.throws(
    () => parseRuntimeCommand(" ".repeat(1024 * 1024 + 1)),
    /1 MiB/,
  );
});

test("Ollama endpoints are fixed to loopback; no remote model host is configurable", () => {
  assert.equal(OLLAMA_API_BASE_URL, "http://127.0.0.1:11434/v1");
  assert.equal(OLLAMA_TAGS_URL, "http://127.0.0.1:11434/api/tags");
});

test("model name validation rejects control characters", () => {
  assert.equal(getModelName({ SONNE_AGENT_MODEL: "qwen3:latest" }), "qwen3:latest");
  assert.throws(() => getModelName({ SONNE_AGENT_MODEL: "bad\nmodel" }), /invalid/i);
});

test("cloud-backed Ollama model tags are rejected", () => {
  assert.throws(
    () => getModelName({ SONNE_AGENT_MODEL: "gemma4:cloud" }),
    /cloud-backed.*disabled/i,
  );
  assert.throws(
    () => getModelName({ SONNE_AGENT_MODEL: "qwen3-cloud" }),
    /cloud-backed.*disabled/i,
  );
});

test("Mastra uses its own file-backed workflow snapshot database", () => {
  assert.equal(
    getMastraDatabaseUrl("/tmp/sonne-agent"),
    "file:/tmp/sonne-agent/mastra-runtime.db",
  );
});
