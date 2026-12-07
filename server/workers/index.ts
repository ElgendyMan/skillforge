import { runOutboxWorker } from "./outboxWorker";
import { processRetentionBatch, retentionDryRunRequested } from "./retentionWorker";
import { closeSync, openSync, utimesSync } from "node:fs";

let stopping = false;
const controller = new AbortController();

async function main() {
  process.on("SIGTERM", () => { stopping = true; controller.abort(); });
  process.on("SIGINT", () => { stopping = true; controller.abort(); });
  const mode = process.env.WORKER_MODE ?? "outbox";
  if (mode === "retention") {
    const report = await processRetentionBatch({ dryRun: retentionDryRunRequested({ dryRun: process.env.RETENTION_DRY_RUN === "true" }) });
    console.log(JSON.stringify({ worker: "retention", report }));
    // A retention run is a one-shot job. Close the process explicitly because
    // the shared MySQL pool keeps the event loop alive.
    process.exit(0);
  }
  const heartbeatPath = process.env.WORKER_HEARTBEAT_FILE;
  const writeHeartbeat = () => {
    if (!heartbeatPath) return;
    try {
      const fd = openSync(heartbeatPath, "a");
      closeSync(fd);
      const now = new Date();
      utimesSync(heartbeatPath, now, now);
    } catch (error) {
      console.error("worker_heartbeat_failed", error instanceof Error ? error.message : "unknown");
    }
  };
  writeHeartbeat();
  const heartbeatTimer = heartbeatPath ? setInterval(writeHeartbeat, 30_000) : undefined;
  await runOutboxWorker({ pollMs: Number(process.env.OUTBOX_POLL_MS ?? 1000), concurrency: Number(process.env.OUTBOX_CONCURRENCY ?? 2), signal: controller.signal });
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  // The shared MySQL pool keeps the event loop alive; exit explicitly after a
  // clean shutdown signal.
  process.exit(0);
}

void main().catch(error => { console.error("worker_failed", error instanceof Error ? error.message : "unknown"); process.exit(1); });
