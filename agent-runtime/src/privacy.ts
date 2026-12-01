/**
 * Sonne is a local-only desktop application. Disable framework/SDK telemetry
 * before importing Mastra and tracing packages. No user override is accepted.
 */
export function enforceLocalPrivacyDefaults(
  env: NodeJS.ProcessEnv = process.env,
): void {
  env.MASTRA_TELEMETRY_DISABLED = "1";
  env.OTEL_SDK_DISABLED = "true";
  env.DO_NOT_TRACK = "1";
}
