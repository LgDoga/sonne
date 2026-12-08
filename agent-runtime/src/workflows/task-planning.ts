import { createHash } from "node:crypto";
import { Agent } from "@mastra/core/agent";
import { createTool } from "@mastra/core/tools";
import { createStep, createWorkflow } from "@mastra/core/workflows";
import { z } from "zod";
import { createLocalLanguageModel } from "../local-gateway.js";
import { getModelName, OLLAMA_TAGS_URL } from "../config.js";
import type { HostBridge } from "../host-bridge.js";

export const TaskPlanSchema = z.object({
  schemaVersion: z.literal(1),
  objective: z.string().min(1).max(2000),
  steps: z.array(z.object({
    key: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/).max(64),
    workerKind: z.enum(["document", "vision", "data", "archive", "verification"]),
    title: z.string().min(1).max(200),
    description: z.string().min(1).max(4000),
    dependencies: z.array(z.string().min(1).max(64)),
    input: z.record(z.string(), z.unknown()).optional(),
  })).min(1),
});

type Plan = z.infer<typeof TaskPlanSchema>;

export function validatePlan(value: unknown): Plan {
  const plan = TaskPlanSchema.parse(value);
  const seen = new Set<string>();
  for (const step of plan.steps) {
    if (seen.has(step.key)) throw new Error("Duplicate task step key: " + step.key);
    for (const dependency of step.dependencies) {
      if (!seen.has(dependency)) {
        throw new Error("Unknown or forward dependency " + dependency + " in " + step.key);
      }
    }
    seen.add(step.key);
  }
  if (!plan.steps.some((step) => step.workerKind === "document")) {
    throw new Error("A document-analysis plan must include a document worker.");
  }

  const verificationSteps = plan.steps.filter((step) => step.workerKind === "verification");
  if (verificationSteps.length > 1) {
    throw new Error("A task plan may contain only one final verification step.");
  }
  const contentSteps = plan.steps.filter((step) => step.workerKind !== "verification");
  for (const workerKind of ["vision", "data", "archive"] as const) {
    if (contentSteps.some((step) => step.workerKind === workerKind)) continue;
    const previous = contentSteps.at(-1)!;
    const key = "required-" + workerKind;
    if (seen.has(key)) throw new Error("Reserved required worker key is already used: " + key);
    const requiredStep = {
      key,
      workerKind,
      title: workerKind + " evidence review",
      description: "Inspect the persisted " + workerKind + " source evidence; explicitly skip only when no such source units exist.",
      dependencies: [previous.key],
    };
    contentSteps.push(requiredStep);
    seen.add(key);
  }

  const previous = contentSteps.at(-1)!;
  const verification = verificationSteps[0];
  const finalVerification = verification
    ? { ...verification, dependencies: [...new Set([...verification.dependencies, previous.key])] }
    : {
        key: "verify-coverage",
        workerKind: "verification" as const,
        title: "Verify source evidence and coverage",
        description: "Independently verify persisted evidence against canonical SQLite source records and fail closed on incomplete coverage.",
        dependencies: [previous.key],
      };
  plan.steps = [...contentSteps, finalVerification];
  return plan;
}

export function createPersistTaskPlanTool(host: HostBridge, taskId: string) {
  return createTool({
    id: "persist-task-plan",
    description: "Persist the ordered task plan and all worker steps into Sonne's canonical Rust SQLite task store. Call exactly once.",
    inputSchema: TaskPlanSchema,
    outputSchema: z.object({
      saved: z.literal(true),
      stepCount: z.number().int().positive(),
      stepIds: z.array(z.string()),
    }),
    execute: async (input) => {
      const plan = validatePlan(input);
      await host.request("save_agent_task_plan", { taskId, plan });
      const stepIds: string[] = [];
      for (const [ordinal, step] of plan.steps.entries()) {
        const idempotencyKey = createHash("sha256")
          .update(taskId + "\0" + step.key).digest("hex");
        const stored = await host.request<{stepId: string}>("upsert_agent_task_step", {
          taskId, stepKey: step.key, workerKind: step.workerKind, ordinal,
          idempotencyKey, dependencies: step.dependencies,
          input: { title: step.title, description: step.description, ...(step.input ? {payload: step.input} : {}) },
          maxAttempts: 3,
        });
        stepIds.push(stored.stepId);
      }
      return { saved: true as const, stepCount: plan.steps.length, stepIds };
    },
  });
}

export function createTaskPlanningWorkflow(host: HostBridge) {
  const step = createStep({
    id: "plan-agent-task",
    inputSchema: z.object({taskId: z.string().min(1).max(128)}),
    outputSchema: z.object({
      taskId: z.string(), runId: z.string(), status: z.literal("planned"),
      modelName: z.string(), stepCount: z.number().int().positive(), stepIds: z.array(z.string()),
    }),
    execute: async ({inputData, abortSignal}) => {
      const {taskId} = inputData;
      const raw = await host.request<unknown>("get_agent_task", {taskId});
      if (!raw || typeof raw !== "object") throw new Error("Sonne task not found: " + taskId);
      const task = z.object({
        id: z.string(), taskType: z.string(), status: z.string(),
        modelName: z.string().nullable().optional(),
        request: z.unknown(), cancelRequested: z.boolean(),
      }).parse(raw);
      if (task.id !== taskId) throw new Error("Task identity mismatch.");
      if (task.cancelRequested) throw new Error("Task cancellation already requested.");
      if (!["queued", "planning"].includes(task.status)) {
        throw new Error("Task cannot enter planning from " + task.status);
      }
      await host.request("set_agent_task_runtime_run", {taskId, runId: taskId});
      if (task.status !== "planning") {
        await host.request("set_agent_task_status", {
          taskId, status: "planning", errorCode: null, errorMessage: null,
        });
      }

      const request = typeof task.request === "string" ? task.request :
        JSON.stringify(task.request);
      const modelName = task.modelName ?? getModelName();
      const cancellation = new AbortController();
      const relayAbort = () => cancellation.abort(abortSignal?.reason ?? new Error("Task planning cancelled."));
      abortSignal?.addEventListener("abort", relayAbort, { once: true });
      if (abortSignal?.aborted) relayAbort();
      let cancellationPoll: ReturnType<typeof setInterval> | undefined;
      const planner = new Agent({
        id: "sonne-task-planner",
        name: "Sonne Task Planner",
        description: "Creates durable, coverage-aware execution plans.",
        instructions: [
          "Create an ordered plan, do not execute it or claim work is complete.",
          "Use worker kinds document, vision, data, archive, verification.",
          "For document analysis include source inventory, extraction, coverage, evidence preservation, analysis and verification as appropriate.",
          "Do not impose user-level file, page, image or document-count caps.",
          "Dependencies may only reference earlier step keys. Persist the plan by calling persistTaskPlan exactly once.",
          "Never invent file contents, extraction results or evidence.",
        ].join("\n"),
        // Use a concrete AI SDK model object. A dynamically-created Agent
        // must not resolve the custom gateway by string ID outside the parent
        // Mastra registry/context.
        model: createLocalLanguageModel(modelName, host),
        tools: {persistTaskPlan: createPersistTaskPlanTool(host, taskId)},
      });
      try {
        const healthResponse = await fetch(OLLAMA_TAGS_URL, {
          signal: AbortSignal.timeout(2500),
        });
        if (!healthResponse.ok) {
          throw new Error(`Ollama health check failed: HTTP ${healthResponse.status}`);
        }
        const tags = await healthResponse.json() as { models?: Array<{ name?: string }> };
        const availableModels = (tags.models ?? [])
          .map((entry) => entry.name)
          .filter((name): name is string => typeof name === "string");
        if (!availableModels.includes(modelName)) {
          throw new Error(
            `Selected local Ollama model "${modelName}" is not installed. Available: ${availableModels.join(", ") || "none"}`,
          );
        }
        cancellationPoll = setInterval(() => {
          void host.request<{ task: { cancelRequested: boolean } }>(
            "get_task_execution_manifest", { taskId },
          ).then((manifest) => {
            if (manifest.task.cancelRequested && !cancellation.signal.aborted) {
              cancellation.abort(new Error("Task planning cancelled by the user."));
            }
          }).catch((error: unknown) => {
            console.error("Task planner cancellation poll failed:", error);
          });
        }, 1000);
        const response = await planner.generate(
          "Task type: " + task.taskType + "\nUser request: " + request,
          {
            activeTools: ["persistTaskPlan"],
            abortSignal: cancellation.signal,
            maxSteps: 2,
            modelSettings: {
              timeout: { totalMs: 90_000, stepMs: 80_000 },
            },
          },
        );
        const toolResult = response.toolResults?.find(
          result => result.payload.toolName === "persistTaskPlan",
        );
        if (!toolResult) throw new Error(
          "Planner did not persist its plan. finishReason=" +
          (response.finishReason ?? "unknown") + "; toolCalls=" +
          (response.toolCalls?.length ?? 0),
        );
        const persisted = z.object({
          saved: z.literal(true), stepCount: z.number().int().positive(),
          stepIds: z.array(z.string()),
        }).parse(toolResult.payload.result);
        return {taskId, runId: taskId, status: "planned" as const,
          modelName, stepCount: persisted.stepCount, stepIds: persisted.stepIds};
      } catch (error) {
        const cancelled = cancellation.signal.aborted || abortSignal?.aborted === true;
        const message = cancelled
          ? "Task planning cancelled by the user."
          : error instanceof Error ? error.message : String(error);
        await host.request("set_agent_task_status", {
          taskId,
          status: cancelled ? "cancelled" : "failed",
          errorCode: cancelled ? "cancelled" : "planning_failed",
          errorMessage: message.slice(0, 2048),
        }).catch(() => undefined);
        throw error;
      } finally {
        if (cancellationPoll) clearInterval(cancellationPoll);
        abortSignal?.removeEventListener("abort", relayAbort);
      }
    },
  });
  return createWorkflow({
    id: "sonne-task-planning",
    description: "Persists an agent-generated task plan in Sonne SQLite.",
    inputSchema: z.object({taskId: z.string().min(1).max(128)}),
    outputSchema: z.object({
      taskId: z.string(), runId: z.string(), status: z.literal("planned"),
      modelName: z.string(), stepCount: z.number().int().positive(), stepIds: z.array(z.string()),
    }),
  }).then(step).commit();
}
