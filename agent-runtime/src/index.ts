import { once } from "node:events";
import { readLines } from "./frames.js";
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

function writeFrame(value: unknown): void {
  const frame = JSON.stringify(value);
  if (Buffer.byteLength(frame) + 1 > MAX_INPUT_LINE_BYTES) throw new Error("IPC output exceeds 8 MiB.");
  process.stdout.write(frame + "\n");
}

function writeResponse(response: RuntimeResponse): void {
  writeFrame({ version: 2, ...response, ...(!response.ok && {
    error: { ...response.error, traceId: response.id, retryable: false },
  }) });
}

async function main(): Promise<void> {
  const [{ createRuntime }, { parseRuntimeCommand }, { runChat, prepareChat }, { runFile, fileModel }] = await Promise.all([
    import("./runtime.js"),
    import("./protocol.js"),
    import("./chat-engine.js"),
    import("./files/runtime.js"),
  ]);

  const hostBridge = createHostBridge({
    timeoutMs: 180_000,
    send: writeFrame,
  });
  const runtime = await createRuntime(hostBridge);
  const files = new Map<string, AbortController>();
  const chats = new Map<string, { controller: AbortController; done: Promise<void> }>();
  let commandQueue = Promise.resolve();
  let shutdownRequested = false;
  let queuedCommands = 0;
  let health: ReturnType<typeof runtime.health> | undefined;
  try {
    for await (const line of readLines(process.stdin, MAX_INPUT_LINE_BYTES)) {
      if (process.stdout.writableNeedDrain) await once(process.stdout, "drain");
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
        continue;
      }

      if (HostResponseSchema.safeParse(value).success) {
        hostBridge.handleResponse(value);
        continue;
      }

      if (
        value && typeof value === "object" &&
        (value as { kind?: unknown }).kind === "runtime.cancel"
      ) {
        const control = value as { taskId?: unknown; reason?: unknown };
        if (typeof control.taskId === "string") {
          const file = files.get(control.taskId);
          if (file) { file.abort(); continue; }
          chats.get(control.taskId)?.controller.abort();
          void runtime.cancelTask(control.taskId, typeof control.reason === "string" ? control.reason : "cancelled")
            .catch((error: unknown) => stderr("Out-of-band task cancellation failed:", error));
        }
        continue;
      }

      const commandId = value && typeof value === "object" && "id" in value && typeof value.id === "string"
        ? value.id.slice(0, 128) : "unknown";
      let command;
      try {
        command = parseRuntimeCommand(line);
      } catch {
        writeResponse({ id: commandId, ok: false, error: { code: "IPC_INVALID_COMMAND", message: "Invalid command, payload size or protocol version." } });
        continue;
      }
      if (command.method === "health") {
        const id = command.id;
        health ??= runtime.health().finally(() => { health = undefined; });
        void health.then(result => writeResponse({ id, ok: true, result }));
        continue;
      }
      if (command.method === "system.hello") {
        writeResponse({ id: command.id, ok: true, result: { version: 2 } });
        continue;
      }
      if (command.method === "chat.prepare") {
        writeResponse({ id: command.id, ok: true, result: prepareChat(command.params) });
        continue;
      }
      if (command.method === "files.run" || command.method === "files.model") {
        const { id, params } = command;
        if (files.size >= 64 || files.has(params.taskId)) {
          writeResponse({ id, ok: false, error: { code: "FILE_BUSY", message: "File queue is full or attempt is already registered" } });
          continue;
        }
        const controller = new AbortController();
        files.set(params.taskId, controller);
        const operation = command.method === "files.run" ? runFile(command.params, hostBridge, controller.signal) : fileModel(command.params, hostBridge, controller.signal);
        void operation
          .then(result => writeResponse({ id, ok: true, result }))
          .catch((error: unknown) => writeResponse({ id, ok: false, error: {
            code: "FILE_STAGE_FAILED", message: error instanceof Error ? error.message.slice(0, 512) : "File processing failed",
          } })).finally(() => files.delete(params.taskId));
        continue;
      }
      if (command.method === "chat.send") {
        const { params, id } = command;
        if (chats.has(params.taskId) || chats.size >= 16) {
          writeResponse({ id, ok: false, error: { code: "CHAT_BUSY", message: "Duplicate task or runtime capacity reached." } });
          continue;
        }
        const controller = new AbortController();
        const done = runChat(params, id, hostBridge, controller.signal)
          .then(result => writeResponse({ id, ok: true, result }))
          .catch((error: unknown) => writeResponse({ id, ok: false, error: {
            code: "CHAT_FAILED", message: error instanceof Error ? error.message.slice(0, 512) : "Chat generation failed.",
          } }))
          .finally(() => chats.delete(params.taskId));
        chats.set(params.taskId, { controller, done });
        continue;
      }
      if (command.method === "shutdown") {
        shutdownRequested = true;
        for (const file of files.values()) file.abort();
        for (const chat of chats.values()) chat.controller.abort();
        hostBridge.close("Runtime shutdown requested.");
        await runtime.shutdown();
        writeResponse({ id: command.id, ok: true, result: { stopped: true } });
        break;
      }
      if (queuedCommands >= 32) {
        writeResponse({ id: command.id, ok: false, error: { code: "RUNTIME_BUSY", message: "Agent Runtime command queue is full." } });
        continue;
      }
      const work = command;
      queuedCommands++;
      commandQueue = commandQueue.then(async () => {
        const command = work;
        try {
          if (shutdownRequested) throw new Error("Runtime is shutting down.");
          let result: unknown;
          switch (command.method) {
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
          writeResponse({
            id: commandId,
            ok: false,
            error: {
              code: "RUNTIME_COMMAND_FAILED",
              message: error instanceof Error ? error.message : String(error),
            },
          });
        } finally {
          queuedCommands--;

        }
      }).catch((error) => {
        stderr(error);
      });
    }
  } finally {
    shutdownRequested = true;
    for (const file of files.values()) file.abort();
    const deadline = setTimeout(() => process.exit(1), 3000);
    deadline.unref();
    hostBridge.close("Runtime input closed.");
    for (const chat of chats.values()) chat.controller.abort();
    await Promise.allSettled([...chats.values()].map(chat => chat.done));
    await commandQueue;
    await runtime.shutdown().catch((error: unknown) => stderr(error));
    clearTimeout(deadline);
  }
}

main().catch((error: unknown) => {
  stderr(error);
  process.exitCode = 1;
});
