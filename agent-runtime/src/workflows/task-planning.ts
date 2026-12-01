import { createHash } from "node:crypto";
import { Agent } from "@mastra/core/agent";
import { createTool } from "@mastra/core/tools";
import { createStep, createWorkflow } from "@mastra/core/workflows";
import { z } from "zod";
import { getLocalModelReference } from "../local-gateway.js";
import type { HostBridge } from "../host-bridge.js";

const PlanSchema = z.object({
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

type Plan = z.infer<typeof PlanSchema>;

function validatePlan(value: unknown): Plan {
  const plan = PlanSchema.parse(value);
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
  return plan;
}

export function createPersistTaskPlanTool(host: HostBridge, taskId: string) {
  return createTool({
    id: "persist-task-plan",
    description: "Persist the ordered task plan and all worker steps into Sonne's canonical Rust SQLite task store. Call exactly once.",
    inputSchema: PlanSchema,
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
      stepCount: z.number().int().positive(), stepIds: z.array(z.string()),
    }),
    execute: async ({inputData}) => {
      const {taskId} = inputData;
      const raw = await host.request<unknown>("get_agent_task", {taskId});
      if (!raw || typeof raw !== "object") throw new Error("Sonne task not found: " + taskId);
      const task = z.object({
        id: z.string(), taskType: z.string(), status: z.string(),
        request: z.unknown(), cancelRequested: z.boolean(),
      }).parse(raw);
      if (task.id !== taskId) throw new Error("Task identity mismatch.");
      if (task.cancelRequested) throw new Error("Task cancellation already requested.");
      if (!["queued", "planning", "failed"].includes(task.status)) {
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
        model: getLocalModelReference(),
        tools: {persistTaskPlan: createPersistTaskPlanTool(host, taskId)},
      });
      try {
        const response = await planner.generate(
          "Task type: " + task.taskType + "\nUser request: " + request,
          {activeTools: ["persistTaskPlan"]},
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
          stepCount: persisted.stepCount, stepIds: persisted.stepIds};
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        await host.request("set_agent_task_status", {
          taskId, status: "failed", errorCode: "planning_failed",
          errorMessage: message.slice(0, 2048),
        }).catch(() => undefined);
        throw error;
      }
    },
  });
  return createWorkflow({
    id: "sonne-task-planning",
    description: "Persists an agent-generated task plan in Sonne SQLite.",
    inputSchema: z.object({taskId: z.string().min(1).max(128)}),
    outputSchema: z.object({
      taskId: z.string(), runId: z.string(), status: z.literal("planned"),
      stepCount: z.number().int().positive(), stepIds: z.array(z.string()),
    }),
  }).then(step).commit();
}
