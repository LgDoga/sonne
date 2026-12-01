import assert from "node:assert/strict";
import test from "node:test";
import { executePlannedTask } from "../src/runtime.js";
import type { HostBridgeClient, HostMethod } from "../src/host-bridge.js";

function fakeHost(options: { images?: number; described?: number; failed?: number } = {}) {
  const calls: Array<{ method: HostMethod; params: Record<string, unknown> }> = [];
  let nextStep = 0;
  const coverage = {
    expected: 2, processed: 2, verified: 2,
    failed: options.failed ?? 0, unsupported: 0, pending: 0,
  };
  const bridge = {
    async request<T>(method: HostMethod, params: Record<string, unknown>): Promise<T> {
      calls.push({ method, params });
      let result: unknown = { saved: true };
      if (method === "get_task_execution_manifest") {
        result = {
          task: { status: "planning", cancelRequested: false },
          sources: [],
          documents: [{
            documentId: "doc-1", chunkCount: 2, tableCount: 0,
            tableChunkCount: 0, assetCount: options.images ?? 0,
            imageAssetCount: options.images ?? 0,
            describedImageAssetCount: options.described ?? 0,
            archiveEntryCount: 0, archiveIncompleteCount: 0,
          }],
          steps: [],
          coverage,
        };
      } else if (method === "inventory_task_document_coverage") {
        result = coverage;
      } else if (method === "verify_task_document_coverage") {
        result = {
          verifiedNow: coverage.verified,
          failedNow: options.failed ?? 0,
          summary: coverage,
        };
      } else if (method === "upsert_agent_task_step") {
        result = { stepId: "step-" + (++nextStep) };
      } else if (method === "set_agent_task_status") {
        result = { id: "task-1", status: params.status };
      }
      return result as T;
    },
  } as HostBridgeClient;
  return { bridge, calls };
}

test("executes all worker gates and completes only evidence-backed tasks", async () => {
  const { bridge, calls } = fakeHost();
  const result = await executePlannedTask("task-1", { status: "planned" }, bridge);
  assert.equal(result.status, "completed");
  assert.equal(result.coverage.verified, result.coverage.expected);
  const workerCalls = calls.filter((call) => call.method === "upsert_agent_task_step");
  assert.deepEqual(workerCalls.map((call) => call.params.workerKind), [
    "document", "vision", "data", "archive", "verification",
  ]);
  const finalStatus = calls.filter((call) => call.method === "set_agent_task_status")
    .at(-1)?.params.status;
  assert.equal(finalStatus, "completed");
});

test("fails closed when embedded images have no persisted OCR or Vision evidence", async () => {
  const { bridge } = fakeHost({ images: 3, described: 2 });
  await assert.rejects(
    executePlannedTask("task-1", { status: "planned" }, bridge),
    /Vision review incomplete: 1 embedded images/,
  );
});

test("fails closed when any required coverage unit is not verified", async () => {
  const { bridge } = fakeHost({ failed: 1 });
  await assert.rejects(
    executePlannedTask("task-1", { status: "planned" }, bridge),
    /Canonical evidence verification failed/,
  );
});
