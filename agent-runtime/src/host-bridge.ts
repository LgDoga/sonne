import { randomUUID } from "node:crypto";
import { z } from "zod";

const HostMethodSchema = z.enum([
  "file_worker",
  "file_next",
  "file_image_chunk",
  "file_result",
  "chat_publish",
  "chat_read_image",
  "chat_file_read",
  "chat_retrieval",
  "task_retrieval",
  "ollama_scheduler_acquire",
  "ollama_scheduler_release",
  "ollama_scheduler_renew",
  "ollama_scheduler_cancel",
  "get_task_execution_manifest",
  "get_task_document_chunks",
  "read_task_document_asset_chunk",
  "inventory_task_document_coverage",
  "verify_task_document_coverage",
  "get_agent_task",
  "set_agent_task_status",
  "save_agent_task_plan",
  "set_agent_task_runtime_run",
  "upsert_agent_task_step",
  "claim_agent_task_step",
  "renew_agent_task_step_lease",
  "release_agent_task_step_lease",
  "set_agent_task_step_status",
  "request_agent_task_cancel",
  "upsert_document_coverage_units",
  "save_document_evidence",
  "set_document_coverage_unit_status",
  "get_document_coverage_summary",
]);

export type HostMethod = z.infer<typeof HostMethodSchema>;

export const HostResponseSchema = z.discriminatedUnion("ok", [
  z.object({
    kind: z.literal("host.response"),
    requestId: z.string().uuid(),
    ok: z.literal(true),
    result: z.unknown(),
  }),
  z.object({
    kind: z.literal("host.response"),
    requestId: z.string().uuid(),
    ok: z.literal(false),
    error: z.object({
      code: z.string().min(1).max(128),
      message: z.string().min(1).max(2048),
    }),
  }),
]);

export const HostRequestEventSchema = z.object({
  kind: z.literal("host.request"),
  requestId: z.string().uuid(),
  method: HostMethodSchema,
  params: z.record(z.string(), z.unknown()),
});

export type HostRequestEvent = z.infer<typeof HostRequestEventSchema>;

type PendingRequest = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
};

export type HostBridgeOptions = {
  send: (event: HostRequestEvent) => void;
  timeoutMs?: number;
};

export function createHostBridge(options: HostBridgeOptions) {
  const pending = new Map<string, PendingRequest>();
  let closed = false;
  const timeoutMs = options.timeoutMs ?? 30_000;

  function request<T>(
    method: HostMethod,
    params: Record<string, unknown>,
  ): Promise<T> {
    if (closed) {
      return Promise.reject(new Error("Rust host bridge is closed."));
    }

    const requestId = randomUUID();
    let event: HostRequestEvent;
    try {
      event = HostRequestEventSchema.parse({
        kind: "host.request",
        requestId,
        method,
        params,
      });
    } catch (error) {
      return Promise.reject(
        error instanceof Error ? error : new Error(String(error)),
      );
    }

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(requestId);
        reject(new Error("Rust host request timed out: " + method));
      }, method === "file_worker" ? 16 * 60_000 : timeoutMs);
      timer.unref();

      pending.set(requestId, {
        resolve: (value) => resolve(value as T),
        reject,
        timer,
      });

      try {
        options.send(event);
      } catch (error) {
        clearTimeout(timer);
        pending.delete(requestId);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  function handleResponse(value: unknown): boolean {
    const parsed = HostResponseSchema.safeParse(value);
    if (!parsed.success) {
      return false;
    }

    const response = parsed.data;
    const waiter = pending.get(response.requestId);
    if (!waiter) {
      return true;
    }

    clearTimeout(waiter.timer);
    pending.delete(response.requestId);

    if (response.ok) {
      waiter.resolve(response.result);
    } else {
      waiter.reject(
        new Error(response.error.code + ": " + response.error.message),
      );
    }

    return true;
  }

  function close(reason = "Rust host bridge closed.") {
    if (closed) {
      return;
    }
    closed = true;
    for (const [requestId, waiter] of pending) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error(reason));
      pending.delete(requestId);
    }
  }

  return {
    request,
    handleResponse,
    close,
    get pendingCount() {
      return pending.size;
    },
    get isClosed() {
      return closed;
    },
  };
}


export type HostBridge = Pick<ReturnType<typeof createHostBridge>, "request">;
export type HostBridgeClient = HostBridge;

/**
 * Binds host calls to the UUID assigned by Rust. Model-generated tool arguments
 * cannot choose or override the task being accessed.
 */
export function createScopedHostBridge(
  bridge: HostBridgeClient,
  assignedTaskId: string,
): HostBridgeClient {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(assignedTaskId)) {
    throw new Error("Invalid assigned task ID.");
  }

  return {
    request<T>(
      method: HostMethod,
      params: Record<string, unknown> = {},
    ): Promise<T> {
      if (Object.hasOwn(params, "taskId")) {
        return Promise.reject(
          new Error("Task scope is assigned by the Rust host and cannot be overridden."),
        );
      }
      return bridge.request<T>(method, {
        ...params,
        taskId: assignedTaskId,
      });
    },
  };
}
