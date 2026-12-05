import { existsSync, statSync } from "node:fs";

export type ReadinessChecks = {
  database: boolean;
  malwareScanner: boolean;
  codeRunner: boolean;
  outboxWorker: boolean;
};

export function isWorkerHeartbeatFresh(path: string | undefined, maxAgeMs = 90_000, now = Date.now()) {
  if (!path || !existsSync(path)) return false;
  try {
    return now - statSync(path).mtimeMs <= maxAgeMs;
  } catch {
    return false;
  }
}

export function evaluateReadiness(input: {
  checks: ReadinessChecks;
  production: boolean;
  requireProviders?: boolean;
}) {
  const requireProviders = input.requireProviders ?? input.production;
  const ready = input.checks.database && (!requireProviders || (input.checks.malwareScanner && input.checks.codeRunner && input.checks.outboxWorker));
  return { ready, status: ready ? "ready" as const : "degraded" as const };
}
