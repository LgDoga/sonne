#!/usr/bin/env node
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdir, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const runtimeRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const entrypoint = resolve(runtimeRoot, "dist", "index.js");
const model = (process.env.SONNE_AGENT_MODEL || "sonne-pro-ai:latest").trim();
const dataDirectory = resolve(
  runtimeRoot,
  ".data",
  "local-smoke-" + Date.now() + "-" + randomUUID(),
);

async function assertRuntimeBuildExists() {
  try {
    const info = await stat(entrypoint);
    assert.ok(info.isFile(), "Agent runtime build must be a file");
  } catch {
    throw new Error(
      "Agent runtime build not found. Run npm run build in agent-runtime first.",
    );
  }
}

function startRuntime(onHostRequest) {
  const child = spawn(process.execPath, [entrypoint], {
    cwd: runtimeRoot,
    env: {
      ...process.env,
      SONNE_AGENT_DATA_DIR: dataDirectory,
      SONNE_AGENT_MODEL: model,
    },
    stdio: ["pipe", "pipe", "pipe"],
  });

  const pending = new Map();
  let exited = false;
  let protocolFailure;

  const exitPromise = new Promise((resolveExit) => {
    child.once("exit", (code, signal) => {
      exited = true;
      for (const [id, waiter] of pending) {
        clearTimeout(waiter.timer);
        waiter.reject(
          new Error(
            "Agent runtime exited before response " + id +
            " (code=" + code + ", signal=" + signal + ")",
          ),
        );
      }
      pending.clear();
      resolveExit({ code, signal });
    });
  });

  const stdout = createInterface({
    input: child.stdout,
    crlfDelay: Infinity,
  });

  stdout.on("line", (line) => {
    let response;
    try {
      response = JSON.parse(line);
    } catch {
      protocolFailure = new Error(
        "Runtime wrote a non-JSON line to stdout: " + line.slice(0, 300),
      );
      for (const [id, waiter] of pending) {
        clearTimeout(waiter.timer);
        waiter.reject(protocolFailure);
        pending.delete(id);
      }
      child.kill("SIGTERM");
      return;
    }

    if (response && response.kind === "host.request") {
      if (typeof onHostRequest !== "function") {
        child.stdin.write(JSON.stringify({
          kind: "host.response", requestId: response.requestId, ok: false,
          error: { code: "SMOKE_HOST_NOT_CONFIGURED", message: "No smoke HostBridge fixture is configured." },
        }) + "\n");
        return;
      }
      Promise.resolve().then(() => onHostRequest(response)).then(
        (result) => child.stdin.write(JSON.stringify({
          kind: "host.response", requestId: response.requestId, ok: true, result,
        }) + "\n"),
        (error) => child.stdin.write(JSON.stringify({
          kind: "host.response", requestId: response.requestId, ok: false,
          error: { code: "SMOKE_HOST_REQUEST_FAILED", message: String(error).slice(0, 2048) },
        }) + "\n"),
      );
      return;
    }

    const waiter = pending.get(response && response.id);
    if (!waiter) {
      return;
    }

    clearTimeout(waiter.timer);
    pending.delete(response.id);

    if (response.ok !== true) {
      waiter.reject(
        new Error(
          (response.error && response.error.message) ||
          "Agent runtime returned an unknown error",
        ),
      );
      return;
    }

    waiter.resolve(response.result);
  });

  child.stderr.on("data", (chunk) => {
    process.stderr.write("[agent-runtime] " + chunk);
  });

  child.once("error", (error) => {
    protocolFailure = error;
    for (const [id, waiter] of pending) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
      pending.delete(id);
    }
  });

  function request(method, params = {}, timeoutMs = 10 * 60 * 1000) {
    if (exited || protocolFailure) {
      return Promise.reject(
        protocolFailure || new Error("Agent runtime is not running"),
      );
    }

    const id = randomUUID();
    const payload = JSON.stringify({ id, method, params });

    return new Promise((resolveResponse, rejectResponse) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        rejectResponse(
          new Error("Timed out waiting for agent runtime method " + method),
        );
      }, timeoutMs);

      pending.set(id, {
        resolve: resolveResponse,
        reject: rejectResponse,
        timer,
      });

      child.stdin.write(payload + "\n", (error) => {
        if (!error) {
          return;
        }
        const waiter = pending.get(id);
        if (!waiter) {
          return;
        }
        clearTimeout(waiter.timer);
        pending.delete(id);
        waiter.reject(error);
      });
    });
  }

  async function stopGracefully() {
    if (exited) {
      return exitPromise;
    }
    try {
      await request("shutdown", {}, 5000);
    } catch {
      // Fall through to bounded process termination.
    }
    if (!exited) {
      const timeout = new Promise((resolveTimeout) => {
        const timer = setTimeout(() => resolveTimeout(null), 3000);
        timer.unref();
      });
      const result = await Promise.race([exitPromise, timeout]);
      if (result === null && !exited) {
        child.kill("SIGTERM");
      }
    }
    return exitPromise;
  }

  return {
    child,
    request,
    exitPromise,
    stopGracefully,
    get exited() {
      return exited;
    },
  };
}

async function main() {
  await assertRuntimeBuildExists();
  await mkdir(dataDirectory, { recursive: true });

  console.log("Sonne local Agent Runtime integration test");
  console.log("Model: " + model);
  console.log("Isolated data: " + dataDirectory);

  const planningFixture = {
    taskId: randomUUID(),
    modelName: (process.env.SONNE_SMOKE_TASK_MODEL || model).trim(),
    status: "queued",
    plan: null,
    steps: [],
  };
  const handlePlanningHostRequest = (event) => {
    const { method, params } = event;
    if (!params || params.taskId !== planningFixture.taskId) {
      throw new Error("Smoke HostBridge rejected an unexpected task scope.");
    }
    switch (method) {
      case "get_agent_task":
        return {
          id: planningFixture.taskId,
          taskType: "smoke-plan",
          status: planningFixture.status,
          modelName: planningFixture.modelName,
          plan: planningFixture.plan,
          request: { prompt: "For this acceptance test, create and persist exactly one valid step: key smoke-document, workerKind document, title Document smoke check, description Verify that the local task planner can persist a valid plan, dependencies []. Call persistTaskPlan exactly once." },
          cancelRequested: false,
        };
      case "set_agent_task_runtime_run":
        return { id: planningFixture.taskId, runtimeRunId: planningFixture.taskId };
      case "set_agent_task_status":
        planningFixture.status = params.status;
        return { id: planningFixture.taskId, status: planningFixture.status };
      case "save_agent_task_plan":
        planningFixture.plan = params.plan;
        return { saved: true };
      case "upsert_agent_task_step": {
        const stepId = "smoke-step-" + (planningFixture.steps.length + 1);
        planningFixture.steps.push({ ...params, stepId });
        return { stepId };
      }
      case "get_task_execution_manifest":
        return {
          task: { status: planningFixture.status, cancelRequested: false },
          documents: [{
            documentId: "smoke-document", chunkCount: 1, tableCount: 0,
            tableChunkCount: 0, assetCount: 0, imageAssetCount: 0,
            describedImageAssetCount: 0, archiveEntryCount: 0, archiveIncompleteCount: 0,
          }],
          steps: planningFixture.steps.map((step) => ({
            stepId: step.stepId, stepKey: step.stepKey, workerKind: step.workerKind, status: "queued",
          })),
          coverage: { expected: 1, verified: 1, failed: 0, unsupported: 0, pending: 0 },
        };
      case "inventory_task_document_coverage":
        return { expected: 1, processed: 1, verified: 1, failed: 0, unsupported: 0, pending: 0 };
      case "set_agent_task_step_status":
        return { saved: true };
      default:
        throw new Error("Unexpected HostBridge method in task-plan smoke: " + method);
    }
  };

  let runtime = startRuntime(handlePlanningHostRequest);

  try {
    const health = await runtime.request("health", {}, 10000);
    assert.equal(
      health.ollamaReachable,
      true,
      "Ollama is not reachable at 127.0.0.1:11434 (" +
        (health.error || health.status || "unknown") + ")",
    );
    assert.equal(health.configuredModel, model);
    assert.equal(
      health.modelAvailable,
      true,
      'Model "' + model + '" is not installed locally. Available: ' +
        health.models.join(", "),
    );
    console.log("PASS 1/6 — local Ollama endpoint and model are available.");

    const toolProbe = await runtime.request(
      "probe.toolCalling",
      {},
      130_000,
    );
    assert.equal(toolProbe.modelToolCalling, "passed");
    assert.equal(toolProbe.toolName, "readCoverageManifest");
    assert.equal(toolProbe.manifest.expected, 6);
    assert.equal(toolProbe.manifest.pages, 2);
    assert.equal(toolProbe.manifest.tables, 1);
    assert.equal(toolProbe.manifest.images, 2);
    assert.deepEqual(
      [...toolProbe.manifest.unitIds].sort(),
      [
        "image:docx:1",
        "image:docx:2",
        "page:1",
        "page:2",
        "section:docx:1",
        "table:sheet-1:A1-C4",
      ].sort(),
      "Tool result must contain every expected synthetic source unit.",
    );
    console.log("SMOKE 2/6 — local model invoked a typed tool against the synthetic fixture.");

    const planned = await runtime.request(
      "task.planProbe",
      { taskId: planningFixture.taskId },
      130000,
    );
    assert.equal(planned.status, "planned");
    assert.equal(planned.modelName, planningFixture.modelName);
    assert.ok(planningFixture.plan && Array.isArray(planningFixture.plan.steps));
    assert.ok(planningFixture.plan.steps.length > 0, "Planner must persist at least one real step");
    assert.equal(planningFixture.steps.length, planningFixture.plan.steps.length);
    assert.equal(planningFixture.status, "planning");
    const psResponse = await fetch("http://127.0.0.1:11434/api/ps", { signal: AbortSignal.timeout(5000) });
    assert.equal(psResponse.ok, true, "Ollama /api/ps must be reachable after planner execution");
    const psPayload = await psResponse.json();
    const residentModels = (psPayload.models || []).map((entry) => entry.name || entry.model);
    assert.ok(residentModels.includes(planningFixture.modelName),
      "Task planner model must be the model actually resident in Ollama: " + residentModels.join(", "));
    console.log("SMOKE 3/6 — planner persisted a synthetic plan through the mocked HostBridge (not a real-document test).");

    const execution = await runtime.request(
      "task.execute",
      { taskId: planningFixture.taskId },
      30000,
    );
    assert.equal(execution.status, "completed");
    assert.equal(planningFixture.status, "completed");
    console.log("SMOKE 4/6 — deterministic coverage gates accepted the synthetic fixture (not AI document analysis).");

    const taskId = "smoke-" + randomUUID();
    const started = await runtime.request(
      "workflow.start",
      { taskId },
      30000,
    );
    assert.equal(started.status, "suspended");
    const suspendedStepPaths = started.suspendedStepPaths;
    assert.ok(
      Array.isArray(suspendedStepPaths) &&
        suspendedStepPaths.some(
          (path) => Array.isArray(path) && path.includes("wait-for-resume"),
        ),
      "Workflow did not suspend at the expected checkpoint. " +
        "Mastra suspended paths: " + JSON.stringify(suspendedStepPaths),
    );
    console.log("PASS 5/6 — workflow checkpoint persisted and suspended.");

    runtime.child.kill("SIGKILL");
    const killed = await runtime.exitPromise;
    assert.equal(killed.signal, "SIGKILL");
    runtime = null;

    runtime = startRuntime();
    const restartedHealth = await runtime.request("health", {}, 10000);
    assert.equal(restartedHealth.ollamaReachable, true);
    assert.equal(restartedHealth.modelAvailable, true);

    const persisted = await runtime.request(
      "workflow.status",
      { taskId },
      30000,
    );
    assert.equal(persisted.found, true);
    assert.equal(persisted.status, "suspended");

    const resumed = await runtime.request(
      "workflow.resume",
      { taskId, resumeToken: "approved-after-process-restart" },
      30000,
    );
    assert.equal(resumed.status, "success");
    assert.equal(
      resumed.result && resumed.result.checkpointMarker,
      "prepared-before-process-exit",
    );
    assert.equal(resumed.result && resumed.result.taskId, taskId);
    console.log("PASS 6/6 — a fresh process recovered and resumed the checkpoint.");

    await runtime.stopGracefully();
    runtime = null;

    console.log("ALL LOCAL AGENT RUNTIME CHECKS PASSED");
    console.log("Data retained for inspection: " + dataDirectory);
  } finally {
    if (runtime && !runtime.exited) {
      await runtime.stopGracefully();
    }
  }
}

main().catch((error) => {
  console.error("LOCAL AGENT RUNTIME CHECK FAILED");
  console.error(error instanceof Error ? error.stack || error.message : error);
  process.exitCode = 1;
});
