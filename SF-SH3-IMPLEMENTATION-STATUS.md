# SF-SH3 implementation status

## Implemented in the current branch

- SF3-001: MCQ submission scoring now joins answers with `attemptQuestionSnapshots.originalQuestionId`.
- SF3-002/003/004/006: dashboard disclosure boundary, allowlisted file DTOs, strict Runner response correlation/protocol, and conditional review idempotency are implemented and tested in PR-A.
- SF3-005: `getCompanyForUser` fails closed when multiple company memberships exist; target-resource checks use company-scoped membership helpers.
- SF3-020 foundation: `outboxEvents` schema/migration, idempotency key, leases, retry/backoff, dead-letter state, and worker entrypoint are implemented.
- SF3-021 partial: submit/review mutations and outbox insertion now run in the same database transaction; notification/email effects are handled by the durable worker. Candidate file upload now commits `pending` metadata and a `file.uploaded` scan event atomically; the worker downloads, scans, and commits the verdict. The real provider still requires the protected integration workflow.
- SF3-022: separate worker entrypoint, SIGTERM cancellation, bounded concurrency and polling settings are implemented.
- SF3-031 partial: retention schema, legal hold, deletion state, bounded worker, dry-run, idempotency, and audit events are implemented behind an approved-policy gate.
- SF3-040/041 partial: shared database-backed fixed-window rate limiting protects code execution, submit, and upload. It is not presented as Redis evidence; a production Redis deployment remains an optional replacement after operational validation.
- SF3-050 partial: worker and provider adapters expose state through database records and bounded error codes; bounded metrics endpoints and production readiness gates are implemented. Alert routing, heartbeat storage across deployment instances, and full dashboards remain deployment work.

- Provider harness: `infra/clamav/docker-compose.yml` pins the official ClamAV 1.4.3 image by digest, keeps the service on a private network, and includes a real daemon healthcheck. `server/malware-scanner.real.test.ts` covers clean, EICAR, and multi-chunk scans when explicitly enabled. `.github/workflows/provider-integration.yml` is manual/protected so ordinary CI does not imply provider evidence.

## Not honestly claimable as production evidence yet

The Sandbox did not have Docker, so no real ClamAV/EICAR run is claimed here. Real ClamAV evidence from the protected workflow, real isolated Runner adversarial evidence, a production Redis deployment, object-storage deletion provider confirmation, legal/product approval of retention periods, backup/restore drill, alert routing, and two-instance operational evidence require controlled provider/deployment environments. The code remains fail-closed when those providers are missing and does not use local execution or unsigned storage access as a fallback.
