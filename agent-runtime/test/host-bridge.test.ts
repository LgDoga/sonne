import test from "node:test";
import assert from "node:assert/strict";
import { createHostBridge } from "../src/host-bridge.js";

test("host bridge emits a correlated allowlisted request and resolves its response", async () => {
  let emitted: unknown;
  const bridge = createHostBridge({
    send: (event) => {
      emitted = event;
    },
  });

  const pending = bridge.request("get_agent_task", {
    taskId: "11111111-1111-4111-8111-111111111111",
  });

  assert.equal(bridge.pendingCount, 1);
  assert.equal(typeof emitted, "object");
  assert.equal((emitted as { kind: string }).kind, "host.request");
  assert.equal((emitted as { method: string }).method, "get_agent_task");

  const requestId = (emitted as { requestId: string }).requestId;
  assert.equal(
    bridge.handleResponse({
      kind: "host.response",
      requestId,
      ok: true,
      result: { id: "task-1", status: "running" },
    }),
    true,
  );

  assert.deepEqual(await pending, { id: "task-1", status: "running" });
  assert.equal(bridge.pendingCount, 0);
});

test("host bridge rejects correlated host errors and cleans pending state", async () => {
  let emitted: unknown;
  const bridge = createHostBridge({ send: (event) => (emitted = event) });

  const pending = bridge.request("save_agent_task_plan", {
    taskId: "11111111-1111-4111-8111-111111111111",
    plan: {},
  });
  const requestId = (emitted as { requestId: string }).requestId;
  bridge.handleResponse({
    kind: "host.response",
    requestId,
    ok: false,
    error: { code: "NOT_FOUND", message: "Agent task not found" },
  });

  await assert.rejects(pending, /NOT_FOUND: Agent task not found/);
  assert.equal(bridge.pendingCount, 0);
});

test("host bridge rejects unknown RPC names before sending", async () => {
  let sendCount = 0;
  const bridge = createHostBridge({ send: () => sendCount++ });

  await assert.rejects(
    bridge.request("filesystem.delete" as never, {}),
    /Invalid (input|option)/,
  );
  assert.equal(sendCount, 0);
});

test("closing host bridge rejects all pending requests", async () => {
  let emitted: unknown;
  const bridge = createHostBridge({ send: (event) => (emitted = event) });

  const pending = bridge.request("get_agent_task", { taskId: "task-1" });
  bridge.close("Runtime stopped.");

  await assert.rejects(pending, /Runtime stopped/);
  assert.equal(bridge.pendingCount, 0);
  assert.equal(bridge.isClosed, true);
});
