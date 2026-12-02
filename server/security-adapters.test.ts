import { afterEach, describe, expect, it } from "vitest";
import { executeIsolated, hashCode } from "./code-execution";
import { scanBytes } from "./malware-scanner";
import { ENV } from "./_core/env";

describe("security adapters", () => {
  const scanner = ENV.malwareScannerUrl;
  const runner = ENV.codeRunnerUrl;
  afterEach(() => { ENV.malwareScannerUrl = scanner; ENV.codeRunnerUrl = runner; });

  it("fails closed when the malware scanner is not configured", async () => {
    ENV.malwareScannerUrl = "";
    await expect(scanBytes(Buffer.from("safe"))).rejects.toThrow("MALWARE_SCANNER_URL is not configured");
  });

  it("fails closed when the isolated runner is not configured", async () => {
    ENV.codeRunnerUrl = "";
    await expect(executeIsolated({ language: "javascript", code: "console.log(1)" })).rejects.toThrow("CODE_RUNNER_URL is not configured");
  });

  it("hashes source without retaining it in the execution contract", () => {
    expect(hashCode("console.log(1)")).toMatch(/^[a-f0-9]{64}$/);
  });
});
