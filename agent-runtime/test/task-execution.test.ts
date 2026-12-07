import assert from "node:assert/strict";
import test from "node:test";
import { executePlannedTask } from "../src/runtime.js";
import type { HostBridgeClient, HostMethod } from "../src/host-bridge.js";

function makePlan(kinds: Array<"document" | "vision" | "data" | "archive" | "verification">) {
  return {
    schemaVersion: 1 as const,
    objective: "Analyze the attached source document.",
    steps: kinds.map((workerKind, index) => ({
      key: "step-" + workerKind,
      workerKind,
      title: workerKind + " worker",
      description: "Execute " + workerKind + " analysis against assigned source evidence.",
      dependencies: index === 0 ? [] : ["step-" + kinds[index - 1]],
    })),
  };
}

function fakeHost(options: {
  images?: number;
  described?: number;
  visionDescribed?: number;
  failed?: number;
  steps?: Array<{
    stepId: string;
    stepKey: string;
    workerKind: string;
    status: string;
    output: unknown;
    attemptCount: number;
    maxAttempts: number;
  }>;
} = {}) {
  const calls: Array<{ method: HostMethod; params: Record<string, unknown> }> = [];
  let nextStep = 0;
  const coverage = {
    expected: 2, processed: 0, verified: 2,
    failed: options.failed ?? 0, unsupported: 0, pending: 0,
  };
  const bridge = {
    async request<T>(method: HostMethod, params: Record<string, unknown>): Promise<T> {
      calls.push({ method, params });
      let result: unknown = { saved: true };
      if (method === "get_task_execution_manifest") {
        result = {
          task: { status: "planning", cancelRequested: false, request: { prompt: "Analyze the source." }, modelName: "local-test-model" },
          sources: [],
          documents: [{
            documentId: "doc-1", chunkCount: 2, tableCount: 0,
            tableChunkCount: 0, assetCount: options.images ?? 0,
            imageAssetCount: options.images ?? 0,
            describedImageAssetCount: options.described ?? 0,
            visionDescribedImageAssetCount: options.visionDescribed ?? 0,
            imageAssets: [],
            archiveEntryCount: 0, archiveIncompleteCount: 0,
          }],
          steps: options.steps ?? [],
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
      } else if (method === "get_task_document_chunks") {
        const offset = Number(params.offset ?? 0);
        const allChunks = [
          { chunkId: "chunk-1", ordinal: 0, chunkType: "text", content: "First source passage.", sectionTitle: "Page 1" },
          { chunkId: "chunk-2", ordinal: 1, chunkType: "text", content: "Second source passage.", sectionTitle: "Page 2" },
        ];
        result = {
          documentId: params.documentId,
          offset,
          total: allChunks.length,
          hasMore: offset + 1 < allChunks.length,
          chunks: allChunks.slice(offset, offset + 1),
        };
      } else if (method === "upsert_agent_task_step") {
        result = { stepId: "step-id-" + (++nextStep) };
      } else if (method === "claim_agent_task_step") {
        result = { claimed: true };
      } else if (method === "renew_agent_task_step_lease") {
        result = { renewed: true };
      } else if (method === "release_agent_task_step_lease") {
        result = { released: true };
      } else if (method === "set_agent_task_status") {
        result = { id: "task-1", status: params.status };
      }
      return result as T;
    },
  } as HostBridgeClient;
  return { bridge, calls };
}

const testWorkerRunner = async (kind: string) => {
  if (kind === "data" || kind === "archive") return { skipped: true, reason: "No matching source units." };
  return { worker: kind, analyzed: true };
};

test("executes the persisted plan with real worker dispatch and completes verified tasks", async () => {
  const { bridge, calls } = fakeHost();
  const plan = makePlan(["document", "vision", "data", "archive", "verification"]);
  const result = await executePlannedTask("task-1", plan, bridge, {
    workerRunner: testWorkerRunner,
  });
  assert.equal(result.status, "completed");
  assert.equal(result.coverage.verified, result.coverage.expected);
  const workerCalls = calls.filter((call) => call.method === "upsert_agent_task_step");
  assert.deepEqual(workerCalls.map((call) => call.params.workerKind), [
    "document", "vision", "data", "archive", "verification",
  ]);
  const completedSteps = calls.filter((call) =>
    call.method === "set_agent_task_step_status" && call.params.status === "completed",
  );
  assert.equal(completedSteps.length, 3);
  const claims = calls.filter((call) => call.method === "claim_agent_task_step");
  const releases = calls.filter((call) => call.method === "release_agent_task_step_lease");
  const stepStatusUpdates = calls.filter((call) => call.method === "set_agent_task_step_status");
  assert.equal(claims.length, 5);
  assert.equal(releases.length, 5);
  assert.ok(stepStatusUpdates.every((call) => typeof call.params.leaseToken === "string"));
  assert.ok(claims.every((call) => typeof call.params.leaseToken === "string"));
  const finalStatus = calls.filter((call) => call.method === "set_agent_task_status")
    .at(-1)?.params.status;
  assert.equal(finalStatus, "completed");
});


test("restores exact persisted document and data outputs without rerunning completed workers", async () => {
  const documentOutput = {
    chunksAnalyzed: 2,
    batches: [
      { documentId: "doc-1", firstOrdinal: 0, lastOrdinal: 0, chunkCount: 1, analysis: "Persisted document analysis [chunk:chunk-1]." },
      { documentId: "doc-1", firstOrdinal: 1, lastOrdinal: 1, chunkCount: 1, analysis: "Persisted second batch [chunk:chunk-2]." },
    ],
  };
  const dataOutput = {
    chunksAnalyzed: 1,
    batches: [
      { documentId: "doc-1", firstOrdinal: 2, lastOrdinal: 2, chunkCount: 1, analysis: "Persisted table analysis [chunk:chunk-table]." },
    ],
  };
  const { bridge, calls } = fakeHost({
    steps: [
      {
        stepId: "persisted-document-step",
        stepKey: "step-document",
        workerKind: "document",
        status: "completed",
        output: documentOutput,
        attemptCount: 1,
        maxAttempts: 3,
      },
      {
        stepId: "persisted-data-step",
        stepKey: "step-data",
        workerKind: "data",
        status: "completed",
        output: dataOutput,
        attemptCount: 1,
        maxAttempts: 3,
      },
    ],
  });
  const executedWorkers: string[] = [];
  const result = await executePlannedTask(
    "task-1",
    makePlan(["document", "vision", "data", "archive", "verification"]),
    bridge,
    {
      workerRunner: async (kind) => {
        executedWorkers.push(kind);
        return testWorkerRunner(kind);
      },
    },
  );

  assert.deepEqual(
    result.outputs.find((output) => output.stepKey === "step-document")?.output,
    documentOutput,
  );
  assert.deepEqual(
    result.outputs.find((output) => output.stepKey === "step-data")?.output,
    dataOutput,
  );
  assert.ok(!executedWorkers.includes("document"));
  assert.ok(!executedWorkers.includes("data"));
  assert.ok(!JSON.stringify(result.outputs).includes('"reused":true'));
  assert.equal(
    calls.filter((call) => call.method === "claim_agent_task_step" &&
      ["persisted-document-step", "persisted-data-step"].includes(String(call.params.stepId))).length,
    0,
  );
});

test("fails closed when a recovered completed step has no persisted output", async () => {
  const { bridge } = fakeHost({
    steps: [{
      stepId: "persisted-document-step",
      stepKey: "step-document",
      workerKind: "document",
      status: "completed",
      output: null,
      attemptCount: 1,
      maxAttempts: 3,
    }],
  });
  await assert.rejects(
    executePlannedTask(
      "task-1",
      makePlan(["document", "vision", "data", "archive", "verification"]),
      bridge,
      { workerRunner: testWorkerRunner },
    ),
    /Persisted output is missing or invalid for recovered task step step-document/,
  );
});

test("retries transient worker failures and persists attempt transitions", async () => {
  const { bridge, calls } = fakeHost();
  let documentAttempts = 0;
  const result = await executePlannedTask(
    "task-1",
    makePlan(["document", "vision", "data", "archive", "verification"]),
    bridge,
    {
      workerRunner: async (kind) => {
        if (kind === "document" && documentAttempts++ === 0) {
          throw new Error("ECONNRESET: local Ollama connection interrupted");
        }
        return kind === "data" || kind === "archive"
          ? { skipped: true, reason: "No matching units." }
          : { analyzed: true };
      },
    },
  );
  assert.equal(documentAttempts, 2);
  assert.equal(result.status, "completed");
  const documentStep = calls.filter((call) =>
    call.method === "set_agent_task_step_status" && call.params.stepId === "step-id-1",
  ).map((call) => call.params.status);
  assert.deepEqual(documentStep, ["running", "failed", "queued", "running", "completed"]);
});

test("document worker paginates source chunks and persists progress checkpoints", async () => {
  const { bridge, calls } = fakeHost();
  const result = await executePlannedTask(
    "task-1",
    makePlan(["document", "vision", "data", "archive", "verification"]),
    bridge,
    {
      generateAnalysis: async (prompt) => {
        assert.match(prompt, /\[chunk:chunk-[12]\]/);
        return "Evidence summary with source citation [chunk:chunk-1].";
      },
    },
  );
  const documentOutput = result.outputs.find((output) => output.worker === "document");
  assert.equal(documentOutput?.status, "completed");
  assert.equal((documentOutput?.output as { chunksAnalyzed: number }).chunksAnalyzed, 2);
  assert.equal((documentOutput?.output as { batches: unknown[] }).batches.length, 2);
  const checkpoints = calls.filter((call) =>
    call.method === "set_agent_task_step_status" &&
    call.params.status === "running" &&
    call.params.checkpoint && typeof call.params.checkpoint === "object" &&
    "chunksProcessed" in call.params.checkpoint,
  );
  assert.ok(checkpoints.length >= 2);
  const lastCheckpoint = checkpoints.at(-1);
  assert.ok(lastCheckpoint);
  assert.equal(
    (lastCheckpoint.params.checkpoint as { chunksProcessed: number }).chunksProcessed,
    2,
  );
});

test("automatically adds the required Vision worker to incomplete persisted plans", async () => {
  const { bridge } = fakeHost({ images: 3, described: 3, visionDescribed: 3 });
  const result = await executePlannedTask(
    "task-1",
    makePlan(["document", "verification"]),
    bridge,
    { workerRunner: testWorkerRunner },
  );
  assert.ok(result.outputs.some((output) => output.worker === "vision"));
});

test("fails closed when OCR exists but an embedded image lacks a Vision description", async () => {
  const { bridge } = fakeHost({ images: 1, described: 1, visionDescribed: 0 });
  await assert.rejects(
    executePlannedTask(
      "task-1",
      makePlan(["document", "vision", "data", "archive", "verification"]),
      bridge,
      { generateAnalysis: async () => "Source-grounded document analysis." },
    ),
    /Canonical image asset inventory/,
  );
});

test("fails closed when any required coverage unit is not verified", async () => {
  const { bridge } = fakeHost({ failed: 1 });
  await assert.rejects(
    executePlannedTask("task-1", makePlan(["document", "verification"]), bridge, {
      workerRunner: testWorkerRunner,
    }),
    /Canonical evidence verification failed/,
  );
});
