import test from "node:test";
import assert from "node:assert/strict";
import { createHostBridge, createScopedHostBridge } from "../src/host-bridge.js";

test("scoped bridge injects only the host-assigned task ID", async () => {
  let emitted: unknown;
  const bridge = createHostBridge({ send: (event) => (emitted = event) });
  const assigned = "11111111-1111-4111-8111-111111111111";
  const scoped = createScopedHostBridge(bridge, assigned);

  const pending = scoped.request("get_agent_task");
  const event = emitted as {
    kind: string;
    requestId: string;
    params: Record<string, unknown>;
  };
  assert.equal(event.kind, "host.request");
  assert.equal(event.params.taskId, assigned);

  bridge.handleResponse({
    kind: "host.response",
    requestId: event.requestId,
    ok: true,
    result: { id: assigned },
  });
  assert.deepEqual(await pending, { id: assigned });
});

test("model-generated parameters cannot override task scope", async () => {
  let sends = 0;
  const bridge = createHostBridge({ send: () => sends++ });
  const scoped = createScopedHostBridge(
    bridge,
    "11111111-1111-4111-8111-111111111111",
  );

  await assert.rejects(
    scoped.request("get_agent_task", {
      taskId: "22222222-2222-4222-8222-222222222222",
    }),
    /cannot be overridden/,
  );
  assert.equal(sends, 0);
});

test("scoped bridge rejects malformed assigned task IDs", () => {
  const bridge = createHostBridge({ send: () => assert.fail("must not send") });
  assert.throws(() => createScopedHostBridge(bridge, "not-a-uuid"), /Invalid assigned task ID/);
});
