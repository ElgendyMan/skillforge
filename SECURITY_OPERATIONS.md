# SkillForge Security Operations

## File scanning

Uploads are stored with `pending` state and a `file.uploaded` Outbox event in the same database transaction; they are not eligible for signed access. The worker downloads the object and, when `MALWARE_SCANNER_URL` points to a reachable ClamAV daemon (`tcp://host:3310`), sends bytes using ClamAV `INSTREAM`; only a `clean` verdict becomes `available`. `FOUND` becomes `quarantined`. Timeout, protocol failure, provider outage, or missing configuration never becomes clean: the event retries and can become dead-lettered while the asset remains unavailable. Scanner provider, verdict, attempts, timestamp, and bounded error code are audited. A supervisor cannot override a non-clean verdict.

The deployment must run ClamAV as a separate restricted service/worker and must remove expired quarantine objects using a lifecycle worker. The application does not claim malware protection when the endpoint is absent.

## Isolated code execution

The candidate `runCode` procedure calls `CODE_RUNNER_URL/v1/execute` and never executes candidate code inside Express. The external runner must create a disposable non-root container or VM with network disabled, read-only base filesystem, bounded temporary storage, seccomp/capability dropping, CPU/memory/PID/wall-clock/output limits, and no application secrets. `CODE_RUNNER_TOKEN` is server-only. Missing provider, unknown language, timeout, or provider failure is rejected/service unavailable rather than falling back to local execution.

Supported logical languages are JavaScript, TypeScript, Python, Go, Rust, and Java. The API stores only request id, code SHA-256, bounded output, status, duration, and exit code.

## Required deployment settings

Set `MALWARE_SCANNER_URL`, `CODE_RUNNER_URL`, and `CODE_RUNNER_TOKEN` through the deployment secret manager. Never commit values. Verify both provider health checks and a harmless test execution before enabling production traffic.

Production `/readyz` also requires a live outbox worker heartbeat. Set `WORKER_HEARTBEAT_FILE` to a path shared by the web process and the worker; `pnpm worker` updates it every 30 seconds and the web process returns `503` when it is missing or older than 90 seconds. This file gate is suitable only when the deployment shares that path; otherwise replace it with an equivalent shared worker-health signal before production rollout.

## Verification

Run `pnpm check`, `pnpm test`, `pnpm test:e2e`, `pnpm build`, and `pnpm audit:prod`. Confirm that pending, quarantined, rejected, expired, and non-owned assets cannot produce signed URLs; confirm runner negative tests for timeout, network, filesystem, process, output, and language limits.

## SF-SH3 operational controls

The repository now contains a durable `outboxEvents` table and a separate `pnpm worker` entrypoint. Submit and review handlers enqueue minimal, idempotent events; the worker claims events with leases, retries with bounded backoff, and records dead-letter audit events. The worker must run as a separate process and its queue lag and dead-letter state must be monitored.

The repository also contains a shared database-backed rate-limit store for security-sensitive operations. It is atomic across web instances and fails closed when the store is unavailable. This is a shared-store implementation, not a claim that Redis is deployed; production deployments may replace it with Redis while preserving the same policy contract.

Retention uses `RETENTION_DRY_RUN=true` by default until the product/legal retention matrix is approved. The deletion worker respects `legalHold`, confirms storage deletion before marking an asset deleted, records retries and audit tombstones, and never treats an unavailable deletion provider as success.
