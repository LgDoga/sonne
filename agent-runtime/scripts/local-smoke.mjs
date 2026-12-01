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

function startRuntime() {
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

  let runtime = startRuntime();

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
    console.log("PASS 1/4 — local Ollama endpoint and model are available.");

    const toolProbe = await runtime.request(
      "probe.toolCalling",
      {},
      10 * 60 * 1000,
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
    console.log("PASS 2/4 — local model executed the typed Mastra tool and returned its actual output.");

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
    console.log("PASS 3/4 — workflow checkpoint persisted and suspended.");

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
    console.log("PASS 4/4 — a fresh process recovered and resumed the checkpoint.");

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
