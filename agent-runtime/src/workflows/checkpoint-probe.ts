import { createStep, createWorkflow } from "@mastra/core/workflows";
import { z } from "zod";

const prepareCheckpoint = createStep({
  id: "prepare-checkpoint",
  inputSchema: z.object({
    taskId: z.string().min(1).max(128),
  }),
  outputSchema: z.object({
    taskId: z.string(),
    checkpointMarker: z.literal("prepared-before-process-exit"),
    preparedAt: z.string(),
  }),
  execute: async ({ inputData }) => ({
    taskId: inputData.taskId,
    checkpointMarker: "prepared-before-process-exit" as const,
    preparedAt: new Date().toISOString(),
  }),
});

const waitForResume = createStep({
  id: "wait-for-resume",
  inputSchema: z.object({
    taskId: z.string(),
    checkpointMarker: z.literal("prepared-before-process-exit"),
    preparedAt: z.string(),
  }),
  suspendSchema: z.object({
    taskId: z.string(),
    checkpointMarker: z.literal("prepared-before-process-exit"),
  }),
  resumeSchema: z.object({
    resumeToken: z.string().min(1).max(256),
  }),
  outputSchema: z.object({
    taskId: z.string(),
    status: z.literal("resumed-and-completed"),
    checkpointMarker: z.literal("prepared-before-process-exit"),
    resumedAt: z.string(),
  }),
  execute: async ({ inputData, resumeData, suspend }) => {
    if (!resumeData?.resumeToken) {
      return await suspend({
        taskId: inputData.taskId,
        checkpointMarker: inputData.checkpointMarker,
      });
    }

    return {
      taskId: inputData.taskId,
      status: "resumed-and-completed" as const,
      checkpointMarker: inputData.checkpointMarker,
      resumedAt: new Date().toISOString(),
    };
  },
});

export const checkpointProbeWorkflow = createWorkflow({
  id: "sonne-checkpoint-probe",
  description:
    "Synthetic durability test: persist a checkpoint, suspend, exit the process, then resume by run ID.",
  inputSchema: z.object({
    taskId: z.string().min(1).max(128),
  }),
  outputSchema: z.object({
    taskId: z.string(),
    status: z.literal("resumed-and-completed"),
    checkpointMarker: z.literal("prepared-before-process-exit"),
    resumedAt: z.string(),
  }),
})
  .then(prepareCheckpoint)
  .then(waitForResume)
  .commit();
