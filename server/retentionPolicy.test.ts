import { describe, expect, it } from "vitest";
import { isRetentionExecutionApproved, retentionDryRunRequested } from "./workers/retentionWorker";
import { storageDeleteProviderConfig } from "./storageDeletion";

describe("retention safety gates", () => {
  it.each([
    [{}, true],
    [{ RETENTION_EXECUTION_ENABLED: "false", RETENTION_POLICY_VERSION: "2026-01", RETENTION_APPROVED_POLICY_VERSION: "2026-01" }, true],
    [{ RETENTION_EXECUTION_ENABLED: "true", RETENTION_POLICY_VERSION: "", RETENTION_APPROVED_POLICY_VERSION: "2026-01" }, true],
    [{ RETENTION_EXECUTION_ENABLED: "true", RETENTION_POLICY_VERSION: "2026-01", RETENTION_APPROVED_POLICY_VERSION: "2025-12" }, true],
  ])("keeps destructive retention disabled for incomplete env %#", (env, expected) => {
    expect(isRetentionExecutionApproved(env)).toBe(false);
    expect(retentionDryRunRequested({ dryRun: false }, env)).toBe(expected);
  });

  it("allows destructive mode only with explicit matching approval", () => {
    const env = { RETENTION_EXECUTION_ENABLED: "true", RETENTION_POLICY_VERSION: "2026-01", RETENTION_APPROVED_POLICY_VERSION: "2026-01" };
    expect(isRetentionExecutionApproved(env)).toBe(true);
    expect(retentionDryRunRequested({ dryRun: false }, env)).toBe(false);
    expect(retentionDryRunRequested({}, env)).toBe(true);
  });
});

describe("storage deletion provider configuration", () => {
  it("rejects missing, http, and non-allowlisted endpoints", () => {
    expect(storageDeleteProviderConfig({}).valid).toBe(false);
    expect(storageDeleteProviderConfig({ STORAGE_DELETE_URL: "http://storage.internal/delete", STORAGE_DELETE_ALLOWED_HOSTS: "storage.internal" }).valid).toBe(false);
    expect(storageDeleteProviderConfig({ STORAGE_DELETE_URL: "https://other.internal/delete", STORAGE_DELETE_ALLOWED_HOSTS: "storage.internal" }).valid).toBe(false);
  });

  it("accepts only an https endpoint whose host is explicitly allowlisted", () => {
    expect(storageDeleteProviderConfig({ STORAGE_DELETE_URL: "https://storage.internal/delete", STORAGE_DELETE_ALLOWED_HOSTS: "storage.internal" }).valid).toBe(true);
  });
});
