import assert from "node:assert/strict";
import test from "node:test";
import { validatePlan } from "../src/workflows/task-planning.js";

test("task planning always persists document, vision, data, archive and final verification workers", () => {
  const plan = validatePlan({
    schemaVersion: 1,
    objective: "Analyze all attached source documents.",
    steps: [{
      key: "read-source",
      workerKind: "document",
      title: "Read source",
      description: "Analyze extracted source chunks.",
      dependencies: [],
    }],
  });
  assert.deepEqual(plan.steps.map((step) => step.workerKind), [
    "document", "vision", "data", "archive", "verification",
  ]);
  assert.deepEqual(plan.steps.map((step) => step.dependencies), [
    [], ["read-source"], ["required-vision"], ["required-data"], ["required-archive"],
  ]);
});

test("task planning rejects plans that omit the document analysis worker", () => {
  assert.throws(() => validatePlan({
    schemaVersion: 1,
    objective: "Verify source.",
    steps: [{
      key: "verify",
      workerKind: "verification",
      title: "Verify",
      description: "Check evidence.",
      dependencies: [],
    }],
  }), /must include a document worker/);
});
