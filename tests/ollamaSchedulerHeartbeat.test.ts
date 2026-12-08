import test from "node:test";
import assert from "node:assert/strict";
import { createChatStream } from "../src/ollamaClient";

for (const mode of ["rejected", "hung"] as const) {
  test(`frontend ${mode} renewal aborts stream and releases once`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
    const calls: string[] = [];
    let resolveRenew: (() => void) | undefined;
    let aborted = false;
    const originalWindow = globalThis.window;
    const originalFetch = globalThis.fetch;
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: { __TAURI_INTERNALS__: { invoke: (method: string) => {
        calls.push(method);
        if (method === "ollama_scheduler_acquire") return Promise.resolve("token");
        if (method === "ollama_scheduler_renew") {
          return mode === "rejected"
            ? Promise.reject(new Error("lease lost"))
            : new Promise<void>((resolve) => { resolveRenew = resolve; });
        }
        return Promise.resolve(true);
      } } },
    });
    globalThis.fetch = async (_input, init) => new Response(new ReadableStream({
      start(controller) {
        init?.signal?.addEventListener("abort", () => {
          aborted = true;
          controller.error(init.signal?.reason);
        }, { once: true });
      },
    }));
    try {
      const request = await createChatStream(
        "http://127.0.0.1:11434",
        { model: "test", stream: true, messages: [] },
        new AbortController().signal,
      );
      const consuming = (async () => {
        for await (const _chunk of request.stream) { /* consume */ }
      })();
      const failed = assert.rejects(consuming);
      t.mock.timers.tick(30_000);
      await new Promise((resolve) => setImmediate(resolve));
      if (mode === "hung") t.mock.timers.tick(30_000);
      await failed;
      assert.equal(aborted, true);
      request.dispose();
      resolveRenew?.();
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(calls.filter((call) => call === "ollama_scheduler_release").length, 1);
      t.mock.timers.tick(120_000);
      assert.equal(calls.filter((call) => call === "ollama_scheduler_renew").length, 1);
    } finally {
      globalThis.fetch = originalFetch;
      if (originalWindow === undefined) delete (globalThis as { window?: Window }).window;
      else Object.defineProperty(globalThis, "window", { configurable: true, value: originalWindow });
    }
  });
}

test("frontend cancellation releases a late scheduler grant exactly once", async () => {
  const calls: string[] = [];
  let grant!: (value: string) => void;
  const originalWindow = globalThis.window;
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { __TAURI_INTERNALS__: { invoke: (method: string) => {
      calls.push(method);
      if (method === "ollama_scheduler_acquire") {
        return new Promise<string>((resolve) => { grant = resolve; });
      }
      return Promise.resolve(true);
    } } },
  });
  try {
    const controller = new AbortController();
    const pending = createChatStream("http://127.0.0.1:11434",
      { model: "test", stream: true, messages: [] }, controller.signal);
    controller.abort();
    await assert.rejects(pending, /cancelled/i);
    grant("late-token");
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(calls.filter((call) => call === "ollama_scheduler_cancel").length, 1);
    assert.equal(calls.filter((call) => call === "ollama_scheduler_release").length, 1);
  } finally {
    if (originalWindow === undefined) delete (globalThis as { window?: Window }).window;
    else Object.defineProperty(globalThis, "window", { configurable: true, value: originalWindow });
  }
});
