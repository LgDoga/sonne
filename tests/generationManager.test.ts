import assert from "node:assert/strict";
import test from "node:test";
import { GenerationManager } from "../src/generation/GenerationManager.ts";

import { applyGenerationPatches, toChatMessages } from "../src/features/chat/messages.ts";

function register(manager: GenerationManager, taskId: string, chatId: string, uiId: number) {
  const controller = new AbortController();
  const handle = manager.register({
    taskId,
    chatId,
    uiId,
    controller,
    modelActivity: { model: "sonne-gemma:latest", profile: "gemma", backend: "ollama", thinking: false },
  });
  return { controller, handle };
}

test("keeps generations independent when the visible chat changes", () => {
  const manager = new GenerationManager();
  register(manager, "task-a", "chat-a", 1);
  register(manager, "task-b", "chat-b", 2);

  assert.equal(manager.hasActiveForChat("chat-a"), true);
  assert.equal(manager.hasActiveForChat("chat-b"), true);
  assert.equal(manager.cancelLatestForChat("chat-b"), true);
  assert.equal(manager.hasActiveForChat("chat-a"), true);
  assert.equal(manager.hasActiveForChat("chat-b"), true, "cancelling remains active until cleanup finishes");
});

test("cancellation aborts only the selected task and is idempotent", () => {
  const manager = new GenerationManager();
  const a = register(manager, "task-a", "chat-a", 1);
  const b = register(manager, "task-b", "chat-b", 2);

  assert.equal(manager.cancel("task-a"), true);
  assert.equal(a.controller.signal.aborted, true);
  assert.equal(b.controller.signal.aborted, false);
  assert.equal(manager.cancel("task-a"), false);
  assert.equal(a.handle.cancelled, true);
});

test("retains the latest assistant snapshot for a chat after view detachment", () => {
  const manager = new GenerationManager();
  register(manager, "assistant-db-id", "chat-a", 42);
  manager.patchMessage("assistant-db-id", { content: "partial answer", visionProgress: "Reading page 2" });
  manager.patchMessage("assistant-db-id", { content: "latest answer" });

  const [session] = manager.getMessagePatches("chat-a");
  assert.equal(session.taskId, "assistant-db-id");
  assert.equal(session.uiId, 42);
  assert.deepEqual(session.messagePatch, {
    content: "latest answer",
    visionProgress: "Reading page 2",
  });
});

test("publishes lifecycle events without allowing a broken subscriber to interrupt work", () => {
  const manager = new GenerationManager();
  const events: string[] = [];
  const originalError = console.error;
  console.error = () => undefined;
  try {
    manager.subscribe(() => { throw new Error("view was unmounted"); });
    manager.subscribe(event => events.push(`${event.type}:${event.session.status}`));
    register(manager, "task-a", "chat-a", 1);
    manager.markRunning("task-a");
    manager.finish("task-a", "completed");
  } finally {
    console.error = originalError;
  }

  assert.deepEqual(events, [
    "registered:preparing",
    "updated:running",
    "finished:completed",
  ]);
  assert.equal(manager.hasActiveForChat("chat-a"), false);
});

test("does not register a task whose cancellation signal is already aborted", () => {
  const manager = new GenerationManager();
  const controller = new AbortController();
  controller.abort();
  assert.throws(() => manager.register({
    taskId: "task-a",
    chatId: "chat-a",
    uiId: 1,
    controller,
    modelActivity: null,
  }), { name: "AbortError" });
});

test("bounds retained terminal snapshots without evicting active work", () => {
  const manager = new GenerationManager();
  for (let index = 0; index < 35; index += 1) {
    const taskId = `terminal-${index}`;
    register(manager, taskId, "chat-a", index);
    manager.patchMessage(taskId, { content: `answer-${index}` });
    manager.finish(taskId, "completed");
  }
  const retained = manager.getMessagePatches("chat-a");
  assert.equal(retained.length, 32);
  assert.equal(retained[0].taskId, "terminal-3");
  assert.equal(retained.at(-1)?.taskId, "terminal-34");

  register(manager, "still-active", "chat-a", 100);
  assert.equal(manager.hasActiveForChat("chat-a"), true);
});

test("reopening a conversation overlays only its live assistant snapshot on stored messages", () => {
  const manager = new GenerationManager();
  register(manager, "assistant-a", "a", 1);
  register(manager, "assistant-b", "b", 2);
  manager.patchMessage("assistant-a", { content: "partial A" });
  manager.patchMessage("assistant-b", { content: "partial B" });

  const stored = toChatMessages({
    chat: { id: "a", title: "A", createdAt: 1, updatedAt: 2 },
    composerAttachments: [],
    messages: [
      { id: "user-a", chatId: "a", role: "user", content: "question", promptContent: "document context",
        modelUsed: null, modeUsed: null, createdAt: 1, attachments: [] },
      { id: "assistant-a", chatId: "a", role: "assistant", content: "", promptContent: null,
        modelUsed: null, modeUsed: null, createdAt: 2, attachments: [] },
    ],
  });
  const visible = applyGenerationPatches(stored, manager.getMessagePatches("a"));
  assert.deepEqual(visible.map(message => message.content), ["question", "partial A"]);
  assert.equal(visible[0].promptContent, "document context");
  assert.equal(stored[1].content, "");
  assert.equal(manager.cancelLatestForChat("b"), true);
  assert.equal(manager.getLatestActiveForChat("a")?.status, "preparing");
});
