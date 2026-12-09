import test from "node:test";
import assert from "node:assert/strict";
import { Agent } from "@mastra/core/agent";
import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { prepareChat, runChat } from "../src/chat-engine.js";
import { createLocalLanguageModel } from "../src/local-gateway.js";
import { BACKENDS } from "../src/shared/modelRouting.js";
import type { HostBridge } from "../src/host-bridge.js";
import { readLines } from "../src/frames.js";

const gemma = "sonne-gemma:latest";
const pro = "sonne-pro-ai:latest";
const instruct = "qwen3:30b-a3b-instruct-2507-q4_K_M";

for (const [manual, toggle, model, think] of [
  [gemma, false, gemma, false], [gemma, true, gemma, true],
  [pro, false, instruct, false], [pro, true, pro, true],
] as const) {
  test(`manual ${manual}, thinking ${toggle}: sends one request to ${model}`, async (t) => {
    const { route, systemPrompt } = prepareChat({
      selectedModel: manual, allowThinking: toggle, prompt: "Hello", modeSetting: "code",
      models: BACKENDS.map(b => b.ollamaModel), instructions: { gemma: "G", "pro-ai": "P" },
    });
    assert.ok(route?.ok);
    assert.equal(route.backend.ollamaModel, model);
    let httpCalls = 0;
    t.mock.method(globalThis, "fetch", async (_url: string, options: RequestInit) => {
      const body = JSON.parse(String(options.body));
      assert.equal(body.model, model);
      assert.equal(body.think, think);
      assert.equal(body.messages[1].content, "older");
      httpCalls++;
      return new Response('{"message":{"thinking":"hidden","content":"<think>private</think>hello"},"done":true}\n');
    });
    const host = { request: async (method: string) => method === "ollama_scheduler_acquire" ? "token" : true } as HostBridge;
    const trace = crypto.randomUUID();
    const reply = await runChat({ model, systemPrompt, thinking: route.userRequestedThinking, history: [{ role: "user", content: "older" }],
      prompt: "Hello", taskId: crypto.randomUUID(), traceId: trace, imageSizes: [] }, trace, host, new AbortController().signal);
    assert.equal(reply.content, "hello");
    assert.equal(httpCalls, 1);
  });
}

test("oversize unterminated input and truncated final frames fail", async () => {
  async function* input() { yield Buffer.alloc(64); yield Buffer.alloc(64); }
  await assert.rejects(Array.fromAsync(readLines(input(), 100)), /limit/);
  await assert.rejects(Array.fromAsync(readLines(input(), 128)), /incomplete/);
});

test("Mastra tool can invoke a second scheduled model before the final agent reply", { timeout: 8000 }, async (t) => {
  let active = false;
  let acquisitions = 0;
  const host = { request: async (method: string) => {
    if (method === "ollama_scheduler_acquire") {
      assert.equal(active, false, "agent held the permit during a nested model call");
      active = true;
      acquisitions++;
      return "lease";
    }
    if (method === "ollama_scheduler_release") active = false;
    return true;
  } } as HostBridge;
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    const request = JSON.parse(String(init.body));
    calls++;
    const tool = calls === 1;
    const message = tool ? { role: "assistant", content: null, tool_calls: [
      { id: "call1", index: 0, type: "function", function: { name: "lookup", arguments: "{}" } },
    ] } : { role: "assistant", content: calls === 2 ? "nested answer" : "final answer" };
    const envelope = { id: "fixture", created: 1, model: pro };
    const reason = tool ? "tool_calls" : "stop";
    if (request.stream) {
      const frame = (delta: unknown, finish_reason: string | null) => "data: " + JSON.stringify({
        ...envelope, object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason }],
      }) + "\n\n";
      return new Response(frame(message, null) + frame({}, reason) + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
    }
    return Response.json({ ...envelope, object: "chat.completion", choices: [{ index: 0, message, finish_reason: reason }] });
  });
  const model = createLocalLanguageModel(pro, host);
  const nested = new Agent({ id: "nested", name: "nested", instructions: "Return text", model });
  const agent = new Agent({
    id: "outer", name: "outer", instructions: "Call lookup", model,
    tools: { lookup: createTool({ id: "lookup", description: "lookup", inputSchema: z.object({}),
      execute: async () => (await nested.generate("fixture", { maxSteps: 1 })).text,
    }) },
  });
  const result = await agent.generate("fixture", { maxSteps: 2 });
  assert.equal(result.text, "final answer");
  assert.equal(result.toolResults[0]?.payload.result, "nested answer");
  assert.equal(acquisitions, 3);
  assert.equal(active, false);
});
