import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import type { HostBridgeClient } from "../host-bridge.js";

const TaskPlanSchema = z.object({
  version: z.literal(1),
  goal: z.string().min(1).max(2000),
  steps: z.array(
    z.object({
      stepKey: z.string().min(1).max(128),
      workerKind: z.enum([
        "file-inventory",
        "document-extraction",
        "ocr",
        "vision",
        "knowledge-index",
        "verification",
      ]),
      description: z.string().min(1).max(1000),
      dependencies: z.array(z.string().min(1).max(128)).max(50),
    }).strict(),
  ).min(1).max(32),
  coveragePolicy: z.object({
    preserveSourceEvidence: z.literal(true),
    allowIncompleteCompletion: z.literal(false),
    splitOversizedOperations: z.literal(true),
  }).strict(),
}).strict();

export type TaskPlan = z.infer<typeof TaskPlanSchema>;

export function createTaskPlanningTools(host: HostBridgeClient) {
  return {
    saveAgentTaskPlan: createTool({
      id: "save-agent-task-plan",
      description:
        "Persist the structured plan for the currently assigned Sonne task. Do not provide a task ID; the host binds this tool to the assigned task.",
      inputSchema: z.object({
        plan: TaskPlanSchema,
      }).strict(),
      outputSchema: z.object({
        saved: z.literal(true),
      }),
      execute: async ({ inputData }) => {
        await host.request("save_agent_task_plan", {
          plan: inputData.plan,
        });
        return { saved: true as const };
      },
    }),
  };
}
