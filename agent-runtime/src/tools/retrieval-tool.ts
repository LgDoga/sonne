import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import type { HostBridge } from "../host-bridge.js";
import { retrieve, queryEmbedder } from "../files/retrieval.js";

// The caller supplies a task-scoped host bridge; the model can only choose query text.
export function createRetrievalTool(host: HostBridge, signal: AbortSignal, tokenBudget: number, taskId?: string) {
  let active = false;
  return createTool({
    id: "retrieve-document-evidence",
    description: "Find targeted evidence in documents assigned to this task. Results are ranked, not exhaustive. Cite exact chunk IDs; never use this to certify full coverage.",
    inputSchema: z.object({ query: z.string().trim().min(1).max(8192) }).strict(),
    execute: async ({ query }) => {
      if (active) throw new Error("Only one retrieval tool call may be active for this worker.");
      active = true;
      try {
        const { hits, coverage, diagnostics, exhaustive } = await retrieve({ query, signal, tokenBudget, limit: 8, multi: true,
          request: input => host.request("task_retrieval", input), embed: queryEmbedder(host, taskId) });
        return { hits, coverage, diagnostics, exhaustive };
      } finally { active = false; }
    },
  });
}
