import { Mastra } from "@mastra/core/mastra";
import { LibSQLStore } from "@mastra/libsql";
import { supervisorAgent } from "./agents/supervisor.js";
import { getLocalGateway } from "./local-gateway.js";
import { getMastraDatabaseUrl } from "./config.js";
import { checkpointProbeWorkflow } from "./workflows/checkpoint-probe.js";

export function createMastraRuntime(dataDirectory: string): Mastra {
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
      checkpointProbeWorkflow,
    },
  });
}
