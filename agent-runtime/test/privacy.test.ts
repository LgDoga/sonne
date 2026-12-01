import test from "node:test";
import assert from "node:assert/strict";
import { enforceLocalPrivacyDefaults } from "../src/privacy.js";

test("local runtime forcibly disables framework and OpenTelemetry export", () => {
  const env: NodeJS.ProcessEnv = {
    MASTRA_TELEMETRY_DISABLED: "false",
    OTEL_SDK_DISABLED: "false",
    DO_NOT_TRACK: "0",
  };

  enforceLocalPrivacyDefaults(env);

  assert.equal(env.MASTRA_TELEMETRY_DISABLED, "1");
  assert.equal(env.OTEL_SDK_DISABLED, "true");
  assert.equal(env.DO_NOT_TRACK, "1");
});
