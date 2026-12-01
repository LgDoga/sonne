import { mkdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import { z } from "zod";
import { createMastraRuntime } from "./mastra.js";
import type { HostBridgeClient } from "./host-bridge.js";
import {
  getDataDirectory,
  getModelName,
  OLLAMA_TAGS_URL,
} from "./config.js";
import { CoverageManifestSchema } from "./tools/coverage-manifest.js";


export async function executePlannedTask(taskId: string, planResult: unknown, hostBridge: HostBridgeClient) {
  const taskHostRequest = <T = unknown>(method: Parameters<HostBridgeClient["request"]>[0], params: Record<string, unknown>) => hostBridge.request<T>(method, params);
  const manifestBefore = await taskHostRequest<{
    task: { status: string; cancelRequested: boolean };
    steps: Array<{ stepId: string; stepKey: string; workerKind: string; status: string }>;
  }>("get_task_execution_manifest", { taskId });
  if (manifestBefore.task.cancelRequested) throw new Error("Task cancellation requested.");
  if (manifestBefore.task.status === "planning") {
    await taskHostRequest("set_agent_task_status", {
      taskId, status: "running", errorCode: null, errorMessage: null,
    });
  }

  const inventory = await taskHostRequest<{
    expected: number; processed: number; verified: number;
    failed: number; unsupported: number; pending: number;
  }>("inventory_task_document_coverage", { taskId });
  const verification = await taskHostRequest<{
    verifiedNow: number; failedNow: number;
    summary: { expected: number; processed: number; verified: number; failed: number; unsupported: number; pending: number };
  }>("verify_task_document_coverage", { taskId });
  if (verification.failedNow > 0 || verification.summary.verified !== verification.summary.expected - verification.summary.unsupported) {
    throw new Error("Canonical evidence verification failed; one or more inventoried source records do not match persisted evidence.");
  }

  const manifest = await taskHostRequest<{
    documents: Array<{
      documentId: string; chunkCount: number; tableCount: number;
      tableChunkCount: number; assetCount: number; imageAssetCount: number;
      describedImageAssetCount: number; archiveEntryCount: number;
      archiveIncompleteCount: number;
    }>;
    steps: Array<{ stepId: string; stepKey: string; workerKind: string; status: string }>;
    coverage: { expected: number; verified: number; failed: number; unsupported: number; pending: number };
    task: { cancelRequested: boolean };
  }>("get_task_execution_manifest", { taskId });

  const requiredWorkers = [
    { kind: "document", key: "execution-document", title: "Document extraction review" },
    { kind: "vision", key: "execution-vision", title: "Image and Vision review" },
    { kind: "data", key: "execution-data", title: "Table and structured data review" },
    { kind: "archive", key: "execution-archive", title: "Archive completeness review" },
    { kind: "verification", key: "execution-verification", title: "Evidence and coverage verification" },
  ] as const;

  let previousKey: string | null = null;
  const workerSteps = [];
  for (const [ordinal, worker] of requiredWorkers.entries()) {
    const idempotencyKey = createHash("sha256")
      .update(taskId + "\0" + worker.key).digest("hex");
    const stored = await taskHostRequest<{ stepId: string }>("upsert_agent_task_step", {
      taskId, stepKey: worker.key, workerKind: worker.kind, ordinal,
      idempotencyKey, dependencies: previousKey ? [previousKey] : [],
      input: { title: worker.title, source: "canonical-file-engine" }, maxAttempts: 3,
    });
    workerSteps.push({ ...worker, stepId: stored.stepId, priorStatus: manifestBefore.steps.find((step) => step.stepKey === worker.key)?.status ?? "queued" });
    previousKey = worker.key;
  }

  const outputs: Array<{ worker: string; status: string; output: unknown }> = [];
  for (const worker of workerSteps) {
    const current = await taskHostRequest<{
      task: { cancelRequested: boolean };
    }>("get_task_execution_manifest", { taskId });
    if (current.task.cancelRequested) {
      await taskHostRequest("set_agent_task_status", {
        taskId, status: "cancelled", errorCode: "cancelled", errorMessage: "Cancellation requested",
      });
      throw new Error("Task cancellation requested.");
    }

    if (worker.priorStatus === "completed" || worker.priorStatus === "skipped") {
      outputs.push({ worker: worker.kind, status: worker.priorStatus, output: { reused: true } });
      continue;
    }

    let output: Record<string, unknown>;
    let skipped = false;
    switch (worker.kind) {
      case "document": {
        const chunks = manifest.documents.reduce((n, d) => n + d.chunkCount, 0);
        if (manifest.documents.length === 0 || chunks === 0) {
          throw new Error("Document worker found no completed extracted document chunks.");
        }
        output = { documents: manifest.documents.length, chunks, source: "sqlite-file-engine" };
        break;
      }
      case "vision": {
        const images = manifest.documents.reduce((n, d) => n + d.imageAssetCount, 0);
        const described = manifest.documents.reduce((n, d) => n + d.describedImageAssetCount, 0);
        skipped = images === 0;
        if (images > 0 && described < images) {
          throw new Error("Vision review incomplete: " + (images - described) +
            " embedded images have no OCR, alt text, or persisted Vision description.");
        }
        output = { images, described, source: "persisted-vision-metadata" };
        break;
      }
      case "data": {
        const tables = manifest.documents.reduce((n, d) => n + d.tableCount, 0);
        const chunks = manifest.documents.reduce((n, d) => n + d.tableChunkCount, 0);
        skipped = tables === 0 && chunks === 0;
        output = { tableSections: tables, structuredChunks: chunks, source: "sqlite-file-engine" };
        break;
      }
      case "archive": {
        const entries = manifest.documents.reduce((n, d) => n + d.archiveEntryCount, 0);
        const incomplete = manifest.documents.reduce((n, d) => n + d.archiveIncompleteCount, 0);
        skipped = entries === 0;
        if (incomplete > 0) {
          throw new Error("Archive review found " + incomplete + " incomplete or unsupported entries.");
        }
        output = { entries, incomplete, source: "sqlite-archive-index" };
        break;
      }
      case "verification": {
        const coverage = manifest.coverage;
        if (coverage.expected === 0 || coverage.verified !== coverage.expected ||
            coverage.failed > 0 || coverage.unsupported > 0 || coverage.pending > 0) {
          throw new Error("Coverage verification failed: expected=" + coverage.expected +
            ", verified=" + coverage.verified + ", failed=" + coverage.failed +
            ", unsupported=" + coverage.unsupported + ", pending=" + coverage.pending);
        }
        output = { ...coverage, evidenceBacked: true, complete: true };
        break;
      }
    }

    if (skipped) {
      await taskHostRequest("set_agent_task_step_status", {
        taskId, stepId: worker.stepId, status: "skipped",
        output, checkpoint: null, errorCode: null, errorMessage: null,
      });
    } else {
      await taskHostRequest("set_agent_task_step_status", {
        taskId, stepId: worker.stepId, status: "running",
        output: null, checkpoint: { worker: worker.kind }, errorCode: null, errorMessage: null,
      });
      await taskHostRequest("set_agent_task_step_status", {
        taskId, stepId: worker.stepId, status: "completed",
        output, checkpoint: null, errorCode: null, errorMessage: null,
      });
    }
    outputs.push({ worker: worker.kind, status: skipped ? "skipped" : "completed", output });
  }

  await taskHostRequest("set_agent_task_status", {
    taskId, status: "verifying", errorCode: null, errorMessage: null,
  });
  const finalManifest = await taskHostRequest<{
    coverage: { expected: number; verified: number; failed: number; unsupported: number; pending: number };
  }>("get_task_execution_manifest", { taskId });
  const coverage = finalManifest.coverage;
  if (coverage.expected === 0 || coverage.verified !== coverage.expected ||
      coverage.failed > 0 || coverage.unsupported > 0 || coverage.pending > 0) {
    throw new Error("Final evidence coverage is incomplete.");
  }
  const completed = await taskHostRequest("set_agent_task_status", {
    taskId, status: "completed", errorCode: null, errorMessage: null,
  });
  return { taskId, status: "completed", plan: planResult, inventory, outputs, coverage, completed };
}

function asErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function createRuntime(hostBridge: HostBridgeClient) {

  const dataDirectory = getDataDirectory();
  const configuredModel = getModelName();
  await mkdir(dataDirectory, { recursive: true });

  const mastra = createMastraRuntime(dataDirectory, hostBridge);
  const checkpointWorkflow = mastra.getWorkflow("checkpointProbeWorkflow");
  const taskPlanningWorkflow = mastra.getWorkflow("taskPlanningWorkflow");

  async function runTaskPlanningWorkflow(taskId: string) {
    const run = await taskPlanningWorkflow.createRun({ runId: taskId });
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    const timeout = new Promise<never>((_, reject) => {
      timeoutHandle = setTimeout(() => {
        timedOut = true;
        // Reject immediately; cancellation is triggered out-of-band and must
        // not itself be able to keep the caller waiting.
        void run.cancel().catch(() => undefined);
        reject(new Error("Task planning timed out after 120 seconds; Mastra workflow cancellation requested."));
      }, 120_000);
    });

    try {
      const result = await Promise.race([
        run.start({ inputData: { taskId } }),
        timeout,
      ]);
      if (result.status !== "success") {
        throw new Error("Task planning workflow did not complete: " + result.status);
      }
      return result.result;
    } catch (error) {
      if (!timedOut) void run.cancel().catch(() => undefined);
      if (timedOut) {
        throw new Error("Task planning timed out after 120 seconds; Mastra workflow cancellation requested.");
      }
      throw error;
    } finally {
      if (timeoutHandle) clearTimeout(timeoutHandle);
    }
  }

  return {
    async health() {
      try {
        const response = await fetch(OLLAMA_TAGS_URL, {
          signal: AbortSignal.timeout(2500),
        });
        if (!response.ok) {
          return {
            ollamaReachable: false,
            configuredModel,
            modelAvailable: false,
            status: response.status,
            models: [],
          };
        }
        const body: unknown = await response.json();
        const modelNames =
          typeof body === "object" && body !== null && "models" in body &&
          Array.isArray(body.models)
            ? body.models
                .map((item: unknown) =>
                  typeof item === "object" && item !== null && "name" in item
                    ? item.name
                    : null,
                )
                .filter((name): name is string => typeof name === "string")
            : [];

        return {
          ollamaReachable: true,
          configuredModel,
          modelAvailable: modelNames.includes(configuredModel),
          status: response.status,
          models: modelNames,
        };
      } catch (error) {
        return {
          ollamaReachable: false,
          configuredModel,
          modelAvailable: false,
          error: asErrorMessage(error),
          models: [],
        };
      }
    },

    async probeToolCalling() {
      const agent = mastra.getAgentById("sonne-supervisor");
      const response = await agent.generate(
        [
          "You must call the readCoverageManifest tool with scope all before answering.",
          "After the tool returns, report the exact expected, page, table and image counts from its result.",
          "Do not estimate, reconstruct, or invent any values.",
        ].join(" "),
        {
          // Ollama's /v1/chat/completions supports tools but does not support
          // the OpenAI tool_choice request field. Restrict the active tool
          // list and let the model select from that one available tool.
          activeTools: ["readCoverageManifest"],
          maxSteps: 2,
          modelSettings: { timeout: { totalMs: 90_000, stepMs: 80_000 } },
        },
      );

      const toolResult = response.toolResults?.find(
        (result) => result.payload.toolName === "readCoverageManifest",
      );
      if (!toolResult) {
        throw new Error(
          "The local model did not execute readCoverageManifest. " +
          "finishReason=" + (response.finishReason ?? "unknown") +
          "; toolCalls=" + (response.toolCalls?.length ?? 0) +
          ". Inspect the model output and Ollama logs.",
        );
      }

      // Validate the actual tool result. Recreating the fixture here would
      // hide a broken tool implementation from this acceptance test.
      const manifest = CoverageManifestSchema.parse(toolResult.payload.result);
      return {
        modelToolCalling: "passed",
        toolName: "readCoverageManifest",
        toolExecutions: 1,
        manifest: {
          sourceId: manifest.sourceId,
          expected: manifest.totals.expected,
          pages: manifest.totals.pages,
          tables: manifest.totals.tables,
          images: manifest.totals.images,
          unitIds: manifest.units.map((unit) => unit.id),
        },
        answer: response.text,
      };
    },

    async probeTaskPlanning(taskId: string) {
      return runTaskPlanningWorkflow(taskId);
    },

    async startTaskPlanning(taskId: string) {
      // Planning is deliberately separate from evidence execution. The UI
      // must complete OCR/Vision/summary work before the Vision worker gate runs.
      return runTaskPlanningWorkflow(taskId);
    },

    async executeTask(taskId: string) {
      const raw = await hostBridge.request<unknown>("get_agent_task", { taskId });
      if (!raw || typeof raw !== "object") throw new Error("Sonne task not found: " + taskId);
      const task = z.object({
        id: z.string(), status: z.string(), plan: z.unknown(),
      }).parse(raw);
      if (task.id !== taskId) throw new Error("Task identity mismatch during execution.");
      if (task.status !== "planning" || task.plan === null || task.plan === undefined) {
        throw new Error("Task is not planned and ready for evidence execution.");
      }
      try {
        return await executePlannedTask(taskId, task.plan, hostBridge);
      } catch (error) {
        const message = asErrorMessage(error).slice(0, 2048);
        const manifest = await hostBridge.request<{
          steps: Array<{ stepId: string; status: string }>;
        }>("get_task_execution_manifest", { taskId }).catch(() => null);
        const activeStep = manifest?.steps.find((step) => step.status === "running");
        if (activeStep) {
          await hostBridge.request("set_agent_task_step_status", {
            taskId, stepId: activeStep.stepId, status: "failed",
            output: null, checkpoint: null, errorCode: "worker_execution_failed",
            errorMessage: message,
          }).catch(() => undefined);
        }
        await hostBridge.request("set_agent_task_status", {
          taskId, status: "failed", errorCode: "worker_execution_failed",
          errorMessage: message,
        }).catch(() => undefined);
        throw error;
      }
    },

    async taskPlanningStatus(taskId: string) {
      const state = await taskPlanningWorkflow.getWorkflowRunById(taskId);
      return state ? { runId: taskId, found: true, status: state.status } :
        { runId: taskId, found: false };
    },

    async startCheckpointProbe(taskId: string) {
      const run = await checkpointWorkflow.createRun({ runId: taskId });
      const result = await run.start({ inputData: { taskId } });
      return {
        runId: taskId,
        status: result.status,
        // Mastra returns suspended execution paths (string[][]), not a flat
        // list of step IDs. Preserve that shape for nested workflows.
        suspendedStepPaths: result.status === "suspended" ? result.suspended : [],
      };
    },

    async resumeCheckpointProbe(taskId: string, resumeToken: string) {
      const run = await checkpointWorkflow.createRun({ runId: taskId });
      const result = await run.resume({
        step: "wait-for-resume",
        resumeData: { resumeToken },
      });

      if (result.status !== "success") {
        return {
          runId: taskId,
          status: result.status,
        };
      }

      return {
        runId: taskId,
        status: result.status,
        result: result.result,
      };
    },

    async checkpointStatus(taskId: string) {
      const state = await checkpointWorkflow.getWorkflowRunById(taskId);
      if (!state) {
        return { runId: taskId, found: false };
      }
      return {
        runId: taskId,
        found: true,
        status: state.status,
      };
    },
  };
}
