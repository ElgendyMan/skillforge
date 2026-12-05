# SkillForge SF-SH2 — Implementation Status

## Base and verification

- Base/head: SF-SH2 hardening is committed in `b254eb3` on PR #2; read this document with the SF-SH3 status and gap register.
- `pnpm check`: passed.
- `pnpm test`: passed, 62 tests; 3 real-provider ClamAV tests skipped because Docker/provider execution is unavailable in this sandbox.
- `pnpm test:e2e`: passed, 15 tests.
- `pnpm build`: passed, including production chunk assertions.
- `pnpm audit:prod`: completed with 6 low-severity findings; no high-severity finding blocked the configured command.

## Implemented in this iteration

- Corrected ClamAV `INSTREAM` framing to use a real NUL command terminator, network-order chunk lengths, a zero-length terminator, bounded response data, strict verdict parsing, endpoint validation, and timeout fail-closed behavior.
- Hardened the external runner adapter with mandatory server token configuration, HTTPS in production, redirect rejection, request correlation, bounded streamed response parsing, Zod response validation, request-ID matching, and bounded stdout/stderr.
- Closed the unauthenticated `/manus-storage/*` bypass. Private assets now return 403 through that route; only the authorized `files.secureAccess` procedure can issue a private signed URL. Public branding uses an isolated `/public-storage/` prefix restricted to `public/companies/` keys.
- Enforced snapshot-only assessment reads for modern attempts. Candidate save, code execution, submit scoring, and company review detail resolve question identity through `originalQuestionId` and reject missing snapshots instead of silently reading live questions.
- Added attachment ownership, attempt binding, and `available` security-state checks to answer persistence.
- Prevented company list/detail/file access to active attempts before submission; company question DTOs omit correct answers and evaluation guides.
- Added explicit attempt transition rules and server-authoritative expiry-at-boundary behavior. Technical issue reporting is conditionally updated and idempotent for an already-paused attempt. Submit uses a conditional state update and does not repeat downstream work when already submitted.
- Added company membership role lookup and applied Owner-only checks to company profile changes, logo upload, and test creation while preserving Reviewer access to review-scoped operations.
- Fixed a UI race where profile query refresh could overwrite user input, and migrated logo rendering to the public branding route.
- Updated seeded isolation/E2E coverage to assert company review occurs after submission, not during an active attempt.

## Still provider- or deployment-dependent

- Real ClamAV daemon integration with EICAR, malformed protocol, socket failure, and timeout evidence must run in a controlled test deployment; this sandbox only validates the adapter contract and fail-closed behavior.
- Runner isolation claims require an adversarial test provider proving network, filesystem, CPU, memory, PID, timeout, and output limits. Express still never executes candidate code locally.
- Transactional outbox/worker, asynchronous scan orchestration, retention state machine, and fixed-window rate limiting are implemented as code, but their production claims remain deployment-dependent until provider-backed execution, multi-instance behavior, and operational evidence exist. Full retakes schema/migration, backup/restore, and production observability still require deployment infrastructure.
- GitHub branch protection and required checks remain repository governance evidence, not a substitute for these provider gates.

The project is not declared fully secure or production-ready solely from this sandbox verification.
