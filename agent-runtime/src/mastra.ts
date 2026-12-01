import { Mastra } from "@mastra/core/mastra";
import { LibSQLStore } from "@mastra/libsql";
import { supervisorAgent } from "./agents/supervisor.js";
import { getLocalGateway } from "./local-gateway.js";
import { getMastraDatabaseUrl } from "./config.js";
import { checkpointProbeWorkflow } from "./workflows/checkpoint-probe.js";\nimport { createTaskPlanningWorkflow } from "./workflows/task-planning.js";\nimport type { HostBridge } from "./host-bridge.js";
import { createAgentTaskPlanningWorkflow } from "./workflows/task-planning.js";
import type { HostBridgeClient } from "./host-bridge.js";

export function createMastraRuntime(
  dataDirectory: string,
  hostBridge: HostBridgeClient,
): Mastra {
  return new Mastra({
    storage: new LibSQLStore({
      id: "sonne-local-agent-runtime",
      url: getMastraDatabaseUrl(dataDirectory),
    }),
    gateways: {
      localOllamaGateway: getLocalGateway(),
    },
    agents: {
      supervisorAgent,
    },
    workflows: {
      checkpointProbeWorkflow,\n      taskPlanningWorkflow: createTaskPlanningWorkflow(hostBridge),
      agentTaskPlanningWorkflow: createAgentTaskPlanningWorkflow(hostBridge),
    },
  });
}
