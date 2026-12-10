import { z } from "zod";

import { ChatParams, PrepareParams } from "./chat-engine.js";

import { FileModel, FileRun } from "./files/runtime.js";

const RequestBase = {
  version: z.literal(2).optional(),
  id: z.string().min(1).max(128),
};

export const RuntimeCommandSchema = z.discriminatedUnion("method", [
  z.object({ ...RequestBase, version: z.literal(2), method: z.literal("files.model"), params: FileModel }),
  z.object({ ...RequestBase, version: z.literal(2), method: z.literal("files.run"), params: FileRun }),
  z.object({ ...RequestBase, version: z.literal(2), method: z.literal("chat.prepare"), params: PrepareParams }),
  z.object({ ...RequestBase, version: z.literal(2), method: z.literal("system.hello") }),
  z.object({ ...RequestBase, version: z.literal(2), method: z.literal("chat.send"), params: ChatParams }),
  z.object({
    ...RequestBase,
    method: z.literal("health"),
  }),
  z.object({
    ...RequestBase,
    method: z.literal("probe.toolCalling"),
  }),
  z.object({
    ...RequestBase,
    method: z.literal("workflow.start"),
    params: z.object({
      taskId: z.string().min(1).max(128),
    }),
  }),
  z.object({
    ...RequestBase,
    method: z.literal("workflow.resume"),
    params: z.object({
      taskId: z.string().min(1).max(128),
      resumeToken: z.string().min(1).max(256),
    }),
  }),
  z.object({
    ...RequestBase,
    method: z.literal("workflow.status"),
    params: z.object({
      taskId: z.string().min(1).max(128),
    }),
  }),
  z.object({
    ...RequestBase,
    method: z.literal("task.plan"),
    params: z.object({ taskId: z.string().uuid() }),
  }),
  z.object({
    ...RequestBase,
    method: z.literal("task.planProbe"),
    params: z.object({ taskId: z.string().uuid() }),
  }),
  z.object({
    ...RequestBase,
    method: z.literal("task.execute"),
    params: z.object({ taskId: z.string().uuid() }),
  }),
  z.object({
    ...RequestBase,
    method: z.literal("shutdown"),
  }),
]);

export type RuntimeCommand = z.infer<typeof RuntimeCommandSchema>;

export type RuntimeResponse =
  | { id: string; ok: true; result: unknown }
  | { id: string; ok: false; error: { code: string; message: string } };

export function parseRuntimeCommand(line: string): RuntimeCommand {
  if (Buffer.byteLength(line, "utf8") > 1024 * 1024) {
    throw new Error("IPC command exceeds the 1 MiB operation limit.");
  }

  const value: unknown = JSON.parse(line);
  return RuntimeCommandSchema.parse(value);
}
