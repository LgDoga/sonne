import { createInterface } from "node:readline";
import { enforceLocalPrivacyDefaults } from "./privacy.js";
import type { RuntimeResponse } from "./protocol.js";
import { HostResponseSchema, createHostBridge } from "./host-bridge.js";

// Set privacy defaults before dynamically loading Mastra or model-provider modules.
enforceLocalPrivacyDefaults();

const stderr = (...values: unknown[]) => {
  const message = values
    .map((value) => value instanceof Error ? value.stack ?? value.message : String(value))
    .join(" ");
  process.stderr.write("[sonne-agent-runtime] " + message + "\n");
};

// Mastra and provider diagnostics must never corrupt the JSON-lines IPC channel.
console.log = stderr;
console.info = stderr;
console.debug = stderr;
console.warn = stderr;
console.error = stderr;

const MAX_INPUT_LINE_BYTES = 8 * 1024 * 1024;

function writeResponse(response: RuntimeResponse): void {
  process.stdout.write(JSON.stringify(response) + "\n");
}

async function main(): Promise<void> {
  const [{ createRuntime }, { parseRuntimeCommand }] = await Promise.all([
    import("./runtime.js"),
    import("./protocol.js"),
  ]);

  const hostBridge = createHostBridge({
    send: (event) => {
      process.stdout.write(JSON.stringify(event) + "\n");
    },
  });
  const runtime = await createRuntime(hostBridge);
  const input = createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
    terminal: false,
  });

  let commandQueue = Promise.resolve();
  let shutdownRequested = false;

  input.on("line", (line) => {
    if (Buffer.byteLength(line, "utf8") > MAX_INPUT_LINE_BYTES) {
      writeResponse({
        id: "unknown",
        ok: false,
        error: {
          code: "IPC_MESSAGE_TOO_LARGE",
          message: "IPC input exceeds the 8 MiB transport operation limit.",
        },
      });
      return;
    }

    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      writeResponse({
        id: "unknown",
        ok: false,
        error: {
          code: "IPC_INVALID_JSON",
          message: "IPC input is not valid JSON.",
        },
      });
      return;
    }

    if (HostResponseSchema.safeParse(value).success) {
      hostBridge.handleResponse(value);
      return;
    }

    if (
      value && typeof value === "object" &&
      (value as { kind?: unknown }).kind === "runtime.cancel"
    ) {
      const control = value as { taskId?: unknown; reason?: unknown };
      if (typeof control.taskId === "string") {
        void runtime.cancelTask(control.taskId, typeof control.reason === "string" ? control.reason : "cancelled")
          .catch((error: unknown) => stderr("Out-of-band task cancellation failed:", error));
      }
      return;
    }

    commandQueue = commandQueue.then(async () => {
      let commandId = "unknown";
      try {
        const command = parseRuntimeCommand(line);
        commandId = command.id;

        if (command.method === "shutdown") {
          await runtime.shutdown();
          writeResponse({ id: command.id, ok: true, result: { stopped: true } });
          shutdownRequested = true;
          input.close();
          return;
        }

        let result: unknown;
        switch (command.method) {
          case "health":
            result = await runtime.health();
            break;
          case "probe.toolCalling":
            result = await runtime.probeToolCalling();
            break;
          case "workflow.start":
            result = await runtime.startCheckpointProbe(command.params.taskId);
            break;
          case "workflow.resume":
            result = await runtime.resumeCheckpointProbe(
              command.params.taskId,
              command.params.resumeToken,
            );
            break;
          case "workflow.status":
            result = await runtime.checkpointStatus(command.params.taskId);
            break;
          case "task.plan":
            result = await runtime.startTaskPlanning(command.params.taskId);
            break;
          case "task.planProbe":
            result = await runtime.probeTaskPlanning(command.params.taskId);
            break;
          case "task.execute":
            result = await runtime.executeTask(command.params.taskId);
            break;
          default: {
            const exhaustive: never = command;
            throw new Error("Unsupported command: " + String(exhaustive));
          }
        }

        writeResponse({ id: command.id, ok: true, result });
      } catch (error) {
        stderr(error);
        writeResponse({
          id: commandId,
          ok: false,
          error: {
            code: "RUNTIME_COMMAND_FAILED",
            message: error instanceof Error ? error.message : String(error),
          },
        });
      } finally {
        if (commandId !== "unknown") {
          const taskId = value && typeof value === "object" &&
            (value as { params?: { taskId?: unknown } }).params &&
            typeof (value as { params: { taskId?: unknown } }).params.taskId === "string"
            ? (value as { params: { taskId: string } }).params.taskId
            : null;
          if (taskId && ["task.plan", "task.execute"].includes(
            (value as { method?: string }).method ?? "",
          )) {
            writeResponse({
              id: "runtime-finished-" + taskId,
              ok: true,
              result: { kind: "runtime.task.finished", taskId },
            });
            process.stdout.write(JSON.stringify({ kind: "runtime.task.finished", taskId }) + "\n");
          }
        }
      }
    }).catch((error) => {
      stderr(error);
    });
  });

  await new Promise<void>((resolve) => input.once("close", resolve));
  await commandQueue;
  await runtime.shutdown().catch((error: unknown) => stderr(error));
  hostBridge.close(
    shutdownRequested ? "Runtime is shutting down." : "Runtime input closed.",
  );
}

main().catch((error: unknown) => {
  stderr(error);
  process.exitCode = 1;
});
