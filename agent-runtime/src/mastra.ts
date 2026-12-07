import { Mastra } from "@mastra/core/mastra";
import { LibSQLStore } from "@mastra/libsql";
import { supervisorAgent } from "./agents/supervisor.js";
import { getLocalGateway } from "./local-gateway.js";
import { getMastraDatabaseUrl } from "./config.js";
import { checkpointProbeWorkflow } from "./workflows/checkpoint-probe.js";
import { createTaskPlanningWorkflow } from "./workflows/task-planning.js";
import type { HostBridge } from "./host-bridge.js";

export function createMastraRuntime(dataDirectory: string, hostBridge: HostBridge): Mastra {
  return new Mastra({
    storage: new LibSQLStore({
      id: "sonne-local-agent-runtime",
      url: getMastraDatabaseUrl(dataDirectory),
    }),
    gateways: { localOllamaGateway: getLocalGateway(hostBridge) },
    // SQLite agent_tasks is the canonical execution ledger. Mastra's
    // generic boot recovery must not restart workflow runs before Rust has
    // reconciled their task status, cancellation flag, and task scope.
    // App startup explicitly resumes only tasks returned by
    // list_recoverable_agent_tasks.
    recovery: {
      workflows: "off",
      workflowConcurrency: 1,
    },
    agents: { supervisorAgent },
    workflows: {
      checkpointProbeWorkflow,
      taskPlanningWorkflow: createTaskPlanningWorkflow(hostBridge),
    },
  });
}
