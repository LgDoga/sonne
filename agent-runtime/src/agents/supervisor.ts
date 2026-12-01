import { Agent } from "@mastra/core/agent";
import { getLocalModelReference } from "../local-gateway.js";
import { readCoverageManifestTool } from "../tools/coverage-manifest.js";

export const supervisorAgent = new Agent({
  id: "sonne-supervisor",
  name: "Sonne Supervisor",
  description: "Coordinates local Sonne tools and durable workflows.",
  instructions: [
    "You are the local supervisor agent for Sonne.",
    "Use only the explicitly registered local tools.",
    "Never invent source counts, file contents, or evidence.",
    "When asked for the synthetic coverage fixture, call readCoverageManifest.",
    "Distinguish fixture/test data from real user documents.",
    "Do not use web search, remote tools, or hosted services.",
  ].join("\n"),
  model: getLocalModelReference(),
  tools: {
    readCoverageManifest: readCoverageManifestTool,
  },
});
