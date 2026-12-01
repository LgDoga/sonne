import { mkdir } from "node:fs/promises";
import { createMastraRuntime } from "./mastra.js";
import { getDataDirectory, OLLAMA_TAGS_URL } from "./config.js";
import { buildSyntheticCoverageManifest } from "./tools/coverage-manifest.js";

function asErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function createRuntime() {
  const dataDirectory = getDataDirectory();
  await mkdir(dataDirectory, { recursive: true });

  const mastra = createMastraRuntime(dataDirectory);
  const checkpointWorkflow = mastra.getWorkflow("checkpointProbeWorkflow");

  return {
    async health() {
      try {
        const response = await fetch(OLLAMA_TAGS_URL, {
          signal: AbortSignal.timeout(2500),
        });
        if (!response.ok) {
          return {
            ollamaReachable: false,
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

        return { ollamaReachable: true, status: response.status, models: modelNames };
      } catch (error) {
        return {
          ollamaReachable: false,
          error: asErrorMessage(error),
          models: [],
        };
      }
    },

    async probeToolCalling() {
      const agent = mastra.getAgentById("sonne-supervisor");
      const response = await agent.generate(
        [
          "Call readCoverageManifest with scope all.",
          "After the tool returns, report the exact expected, page, table and image counts.",
          "Do not infer or invent values.",
        ].join(" "),
        {
          toolChoice: "required",
          activeTools: ["readCoverageManifest"],
        },
      );

      const toolResults = response.toolResults ?? [];
      const called = toolResults.some(
        (result) => result.payload.toolName === "readCoverageManifest",
      );
      if (!called) {
        throw new Error(
          "The local model did not execute readCoverageManifest. Inspect the returned model steps and Ollama logs.",
        );
      }

      const manifest = buildSyntheticCoverageManifest();
      return {
        modelToolCalling: "passed",
        toolName: "readCoverageManifest",
        toolExecutions: toolResults.length,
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

    async startCheckpointProbe(taskId: string) {
      const run = await checkpointWorkflow.createRun({ runId: taskId });
      const result = await run.start({ inputData: { taskId } });
      return {
        runId: taskId,
        status: result.status,
        suspendedSteps: result.status === "suspended" ? result.suspended : [],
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
