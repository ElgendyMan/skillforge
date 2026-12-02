# SkillForge Security Operations

## File scanning

Uploads are stored with `pending` state and are not eligible for signed access. When `MALWARE_SCANNER_URL` points to a reachable ClamAV daemon (`tcp://host:3310`), the server sends the bytes using ClamAV `INSTREAM`; only a `clean` verdict becomes `available`. `FOUND` becomes `quarantined`, and timeout, protocol failure, or missing configuration becomes `rejected` (fail-closed). Scanner provider, verdict, attempts, timestamp, and bounded error code are audited. A supervisor cannot override a non-clean verdict.

The deployment must run ClamAV as a separate restricted service/worker and must remove expired quarantine objects using a lifecycle worker. The application does not claim malware protection when the endpoint is absent.

## Isolated code execution

The candidate `runCode` procedure calls `CODE_RUNNER_URL/v1/execute` and never executes candidate code inside Express. The external runner must create a disposable non-root container or VM with network disabled, read-only base filesystem, bounded temporary storage, seccomp/capability dropping, CPU/memory/PID/wall-clock/output limits, and no application secrets. `CODE_RUNNER_TOKEN` is server-only. Missing provider, unknown language, timeout, or provider failure is rejected/service unavailable rather than falling back to local execution.

Supported logical languages are JavaScript, TypeScript, Python, Go, Rust, and Java. The API stores only request id, code SHA-256, bounded output, status, duration, and exit code.

## Required deployment settings

Set `MALWARE_SCANNER_URL`, `CODE_RUNNER_URL`, and `CODE_RUNNER_TOKEN` through the deployment secret manager. Never commit values. Verify both provider health checks and a harmless test execution before enabling production traffic.

## Verification

Run `pnpm check`, `pnpm test`, `pnpm test:e2e`, `pnpm build`, and `pnpm audit:prod`. Confirm that pending, quarantined, rejected, expired, and non-owned assets cannot produce signed URLs; confirm runner negative tests for timeout, network, filesystem, process, output, and language limits.
