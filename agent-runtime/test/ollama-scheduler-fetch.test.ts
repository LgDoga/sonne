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

test("scheduler fetch forwards the signal from a Request input", async () => {
  const calls: string[] = [];
  const bridge = {
    request: async (method: string) => {
      calls.push(method);
      if (method === "ollama_scheduler_acquire") return "lease-token";
      return true;
    },
  } as unknown as HostBridge;

  const caller = new AbortController();
  let forwardedSignal: AbortSignal | null | undefined;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_input, init) => {
    forwardedSignal = init?.signal;
    return new Response("model output");
  };

  try {
    const request = new Request(
      "http://127.0.0.1:11434/v1/chat/completions",
      { signal: caller.signal },
    );
    const response = await createSchedulerFetch(bridge)(request);

    assert.ok(forwardedSignal);
    assert.equal(forwardedSignal?.aborted, false);

    caller.abort(new Error("caller cancelled"));

    assert.equal(forwardedSignal?.aborted, true);
    await response.text();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(calls.filter((method) => method === "ollama_scheduler_release").length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("scheduler fetch aborts and releases the request when heartbeat renewal fails", async () => {
  const calls: string[] = [];
  const bridge = {
    request: async (method: string) => {
      calls.push(method);
      if (method === "ollama_scheduler_acquire") return "lease-token";
      if (method === "ollama_scheduler_renew") {
        throw new Error("lease lost");
      }
      return true;
    },
  } as unknown as HostBridge;

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_input, init) => {
    const signal = init?.signal;
    return new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        signal?.addEventListener("abort", () => {
          controller.error(signal.reason ?? new Error("aborted"));
        }, { once: true });
      },
    }));
  };

  try {
    const response = await createSchedulerFetch(bridge, 10)(
      "http://127.0.0.1:11434/v1/chat/completions",
    );

    await assert.rejects(response.text(), /lease lost/);
    await new Promise((resolve) => setImmediate(resolve));

    assert.ok(calls.includes("ollama_scheduler_renew"));
    assert.equal(calls.filter((method) => method === "ollama_scheduler_release").length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("hung renewal aborts the stream and releases once even if renewal resolves late", async () => {
  const calls: string[] = [];
  let resolveRenew!: (value: boolean) => void;
  let aborted = false;
  const bridge = {
    request: (method: string) => {
      calls.push(method);
      if (method === "ollama_scheduler_acquire") return Promise.resolve("lease-token");
      if (method === "ollama_scheduler_renew") {
        return new Promise<boolean>((resolve) => { resolveRenew = resolve; });
      }
      return Promise.resolve(true);
    },
  } as unknown as HostBridge;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_input, init) => new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      init?.signal?.addEventListener("abort", () => {
        aborted = true;
        controller.error(init.signal?.reason);
      }, { once: true });
    },
  }));
  try {
    const response = await createSchedulerFetch(bridge, 10, 20)("http://127.0.0.1:11434/v1/chat/completions");
    await assert.rejects(response.text(), /renewal timed out/);
    assert.equal(aborted, true);
    resolveRenew(true);
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(calls.filter((method) => method === "ollama_scheduler_release").length, 1);
    assert.equal(calls.filter((method) => method === "ollama_scheduler_renew").length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Stop releases an admitted lease even when the caller never reads the response", async t => {
  const calls: string[] = [];
  const host = { request: async (method: string) => {
    calls.push(method);
    return method === "ollama_scheduler_acquire" ? "token" : true;
  } };
  let cancelled = false;
  t.mock.method(globalThis, "fetch", async () => new Response(new ReadableStream({
    cancel() { cancelled = true; },
  })));
  const stop = new AbortController();
  await createSchedulerFetch(host as unknown as HostBridge)("http://127.0.0.1:11434/api/chat", { signal: stop.signal });
  stop.abort();
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(cancelled);
  assert.equal(calls.filter(c => c === "ollama_scheduler_release").length, 1);
});
