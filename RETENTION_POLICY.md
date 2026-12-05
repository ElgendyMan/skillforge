# SkillForge data retention policy gate

This repository contains lifecycle enforcement code, but automated destructive deletion must remain disabled until product, legal, and data owners approve the retention periods below. The existing 30-day `fileAssets.expiresAt` value is an implementation default for development fixtures, not an approved legal policy.

| Data class | Purpose | Approved retention | Deletion behavior | Legal hold exception | Owner/status |
|---|---|---:|---|---|---|
| Candidate evidence uploads | Assessment review | TBD | Storage deletion, then DB tombstone | Required | Product + Legal approval pending |
| Camera/screen recordings | Integrity review | TBD | Storage deletion, then DB tombstone | Required | Product + Legal approval pending |
| Candidate profile attachments | Candidate profile | TBD | Storage deletion and metadata minimization | Required | Product + Legal approval pending |
| Company logos/public branding | Company presentation | TBD | Storage deletion after company removal/expiry | Optional | Product approval pending |
| Quarantined/rejected files | Security investigation | TBD | Separate short security hold, then deletion | Required | Security + Legal approval pending |
| Runner execution metadata/output | Debugging and audit | TBD | Delete bounded output and metadata | Required | Security + Legal approval pending |
| Audit logs/security events | Accountability | TBD | Controlled log retention/minimization | Required | Security + Legal approval pending |
| Outbox/dead-letter payloads | Reliable delivery/debugging | TBD | Purge after resolution and audit tombstone | Required | Operations approval pending |
| Database backups/object versions | Disaster recovery | TBD | Provider lifecycle expiration and verified restore | Required | Operations + Legal approval pending |

Until approvals are recorded, run retention only in `RETENTION_DRY_RUN=true` mode. A production enablement change must include the approved periods, owner, effective date, legal-hold procedure, restore behavior, and rollback plan.
