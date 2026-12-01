import { mkdir } from "node:fs/promises";
import { createMastraRuntime } from "./mastra.js";
import type { HostBridgeClient } from "./host-bridge.js";
import {
  getDataDirectory,
  getModelName,
  OLLAMA_TAGS_URL,
} from "./config.js";
import { CoverageManifestSchema } from "./tools/coverage-manifest.js";\nimport type { HostBridge } from "./host-bridge.js";

function asErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function createRuntime(hostBridge: HostBridgeClient) {
  const dataDirectory = getDataDirectory();
  const configuredModel = getModelName();
  await mkdir(dataDirectory, { recursive: true });

  const mastra = createMastraRuntime(dataDirectory, hostBridge);
  const checkpointWorkflow = mastra.getWorkflow("checkpointProbeWorkflow");\n  const taskPlanningWorkflow = mastra.getWorkflow("taskPlanningWorkflow");

  return {
    async health() {
      try {
        const response = await fetch(OLLAMA_TAGS_URL, {
          signal: AbortSignal.timeout(2500),
        });
        if (!response.ok) {
          return {
            ollamaReachable: false,
            configuredModel,
            modelAvailable: false,
            status: response.status,
            models: [],
          };
        }
        const body: unknown = await response.json();
        const modelNames =
          typeof body === "object" && body !== null && "models" in body &&
          Array.isArray(body.models)
            ? body.models
                .map((item: unknown) =>
                  typeof item === "object" && item !== null && "name" in item
                    ? item.name
                    : null,
                )
                .filter((name): name is string => typeof name === "string")
            : [];

        return {
          ollamaReachable: true,
          configuredModel,
          modelAvailable: modelNames.includes(configuredModel),
          status: response.status,
          models: modelNames,
        };
      } catch (error) {
        return {
          ollamaReachable: false,
          configuredModel,
          modelAvailable: false,
          error: asErrorMessage(error),
          models: [],
        };
      }
    },

    async probeToolCalling() {
      const agent = mastra.getAgentById("sonne-supervisor");
      const response = await agent.generate(
        [
          "You must call the readCoverageManifest tool with scope all before answering.",
          "After the tool returns, report the exact expected, page, table and image counts from its result.",
          "Do not estimate, reconstruct, or invent any values.",
        ].join(" "),
        {
          // Ollama's /v1/chat/completions supports tools but does not support
          // the OpenAI tool_choice request field. Restrict the active tool
          // list and let the model select from that one available tool.
          activeTools: ["readCoverageManifest"],
        },
      );

      const toolResult = response.toolResults?.find(
        (result) => result.payload.toolName === "readCoverageManifest",
      );
      if (!toolResult) {
        throw new Error(
          "The local model did not execute readCoverageManifest. " +
          "finishReason=" + (response.finishReason ?? "unknown") +
          "; toolCalls=" + (response.toolCalls?.length ?? 0) +
          ". Inspect the model output and Ollama logs.",
        );
      }

      // Validate the actual tool result. Recreating the fixture here would
      // hide a broken tool implementation from this acceptance test.
      const manifest = CoverageManifestSchema.parse(toolResult.payload.result);
      return {
        modelToolCalling: "passed",
        toolName: "readCoverageManifest",
        toolExecutions: 1,
        manifest: {
          sourceId: manifest.sourceId,
          expected: manifest.totals.expected,
          pages: manifest.totals.pages,
          tables: manifest.totals.tables,
          images: manifest.totals.images,
          unitIds: manifest.units.map((unit) => unit.id),
        },
        answer: response.text,
      };
    },

    async planTask(taskId: string, prompt: string) {
      const workflow = mastra.getWorkflow("agentTaskPlanningWorkflow");
      const run = await workflow.createRun({ runId: taskId + "-plan" });
      const result = await run.start({
        inputData: { taskId, prompt },
      });
      return {
        runId: taskId + "-plan",
        status: result.status,
        result: result.status === "success" ? result.result : null,
      };
    },

    async startTaskPlanning(taskId: string) {
      const run = await taskPlanningWorkflow.createRun({ runId: taskId });
      const result = await run.start({ inputData: { taskId } });
      if (result.status !== "success") {
        throw new Error("Task planning workflow did not complete: " + result.status);
      }
      return result.result;
    },

    async taskPlanningStatus(taskId: string) {
      const state = await taskPlanningWorkflow.getWorkflowRunById(taskId);
      return state ? { runId: taskId, found: true, status: state.status } :
        { runId: taskId, found: false };
    },

    async startCheckpointProbe(taskId: string) {
      const run = await checkpointWorkflow.createRun({ runId: taskId });
      const result = await run.start({ inputData: { taskId } });
      return {
        runId: taskId,
        status: result.status,
        // Mastra returns suspended execution paths (string[][]), not a flat
        // list of step IDs. Preserve that shape for nested workflows.
        suspendedStepPaths: result.status === "suspended" ? result.suspended : [],
      };
    },

    async resumeCheckpointProbe(taskId: string, resumeToken: string) {
      const run = await checkpointWorkflow.createRun({ runId: taskId });
      const result = await run.resume({
        step: "wait-for-resume",
        resumeData: { resumeToken },
      });

      if (result.status !== "success") {
        return {
          runId: taskId,
          status: result.status,
        };
      }

      return {
        runId: taskId,
        status: result.status,
        result: result.result,
      };
    },

    async checkpointStatus(taskId: string) {
      const state = await checkpointWorkflow.getWorkflowRunById(taskId);
      if (!state) {
        return { runId: taskId, found: false };
      }
      return {
        runId: taskId,
        found: true,
        status: state.status,
      };
    },
  };
}
