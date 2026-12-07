import test from "node:test";
import assert from "node:assert/strict";
import type { HostBridge } from "../src/host-bridge.js";
import { createSchedulerFetch } from "../src/local-gateway.js";

test("scheduler fetch holds its lease until the response body is consumed", async () => {
  const calls: string[] = [];
  const bridge = {
    request: async (method: string, params: Record<string, unknown>) => {
      calls.push(method);
      if (method === "ollama_scheduler_acquire") return "lease-token";
      if (method === "ollama_scheduler_release") return true;
      throw new Error("Unexpected scheduler method: " + method);
    },
  } as unknown as HostBridge;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("model output");
  try {
    const response = await createSchedulerFetch(bridge)("http://127.0.0.1:11434/v1/chat/completions");
    assert.deepEqual(calls, ["ollama_scheduler_acquire"]);
    assert.equal(await response.text(), "model output");
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(calls, ["ollama_scheduler_acquire", "ollama_scheduler_release"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("scheduler fetch releases its lease when the local request fails", async () => {
  const calls: string[] = [];
  const bridge = {
    request: async (method: string) => {
      calls.push(method);
      if (method === "ollama_scheduler_acquire") return "lease-token";
      return true;
    },
  } as unknown as HostBridge;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("connection reset"); };
  try {
    await assert.rejects(
      createSchedulerFetch(bridge)("http://127.0.0.1:11434/v1/chat/completions"),
      /connection reset/,
    );
    assert.deepEqual(calls, ["ollama_scheduler_acquire", "ollama_scheduler_release"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("cancelling a queued scheduler request removes it and releases a late grant", async () => {
  const calls: string[] = [];
  let grant!: (token: string) => void;
  const bridge = {
    request: (method: string) => {
      calls.push(method);
      if (method === "ollama_scheduler_acquire") {
        return new Promise<string>((resolve) => { grant = resolve; });
      }
      return Promise.resolve(true);
    },
  } as unknown as HostBridge;
  const controller = new AbortController();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("must not be requested");
  try {
    const pending = createSchedulerFetch(bridge)(
      "http://127.0.0.1:11434/v1/chat/completions",
      { signal: controller.signal },
    );
    await new Promise((resolve) => setImmediate(resolve));
    controller.abort(new Error("cancelled"));
    await assert.rejects(pending, /cancelled/);
    assert.ok(calls.includes("ollama_scheduler_cancel"));
    grant("late-lease");
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(calls.includes("ollama_scheduler_release"));
    assert.equal(calls.includes("ollama_scheduler_acquire") && calls.includes("ollama_scheduler_cancel"), true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
