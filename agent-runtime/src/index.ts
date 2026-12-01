import { createInterface } from "node:readline";
import { createRuntime } from "./runtime.js";
import { parseRuntimeCommand, type RuntimeResponse } from "./protocol.js";

const stderr = (...values: unknown[]) => {
  const message = values
    .map((value) => value instanceof Error ? value.stack ?? value.message : String(value))
    .join(" ");
  process.stderr.write(`[sonne-agent-runtime] ${message}\n`);
};

// Mastra and provider diagnostics must never corrupt the JSON-lines IPC channel.
console.log = stderr;
console.info = stderr;
console.debug = stderr;
console.warn = stderr;
console.error = stderr;

const MAX_LINE_BYTES = 1024 * 1024;

function writeResponse(response: RuntimeResponse): void {
  process.stdout.write(`${JSON.stringify(response)}\n`);
}

async function main(): Promise<void> {
  const runtime = await createRuntime();
  const input = createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
    terminal: false,
  });

  for await (const line of input) {
    if (Buffer.byteLength(line, "utf8") > MAX_LINE_BYTES) {
      writeResponse({
        id: "unknown",
        ok: false,
        error: {
          code: "IPC_MESSAGE_TOO_LARGE",
          message: "IPC command exceeds the 1 MiB operation limit.",
        },
      });
      continue;
    }

    let commandId = "unknown";
    try {
      const command = parseRuntimeCommand(line);
      commandId = command.id;

      if (command.method === "shutdown") {
        writeResponse({ id: command.id, ok: true, result: { stopped: true } });
        break;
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
        default: {
          const exhaustive: never = command;
          throw new Error(`Unsupported command: ${String(exhaustive)}`);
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
    }
  }

  input.close();
}

main().catch((error: unknown) => {
  stderr(error);
  process.exitCode = 1;
});
