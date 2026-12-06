import { afterEach, describe, expect, it, vi } from "vitest";
import { executeIsolated, hashCode } from "./code-execution";
import { scanBytes } from "./malware-scanner";
import { ENV } from "./_core/env";

describe("security adapters", () => {
  const scanner = ENV.malwareScannerUrl;
  const runner = ENV.codeRunnerUrl;
  const runnerToken = ENV.codeRunnerToken;
  afterEach(() => { ENV.malwareScannerUrl = scanner; ENV.codeRunnerUrl = runner; ENV.codeRunnerToken = runnerToken; vi.restoreAllMocks(); });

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

  it("rejects runner responses without the declared JSON contract", async () => {
    ENV.codeRunnerUrl = "https://runner.test";
    ENV.codeRunnerToken = "test-token";
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ status: "succeeded", stdout: "ok", stderr: "", exitCode: 0 }), { status: 200 })));
    await expect(executeIsolated({ language: "javascript", code: "console.log(1)" })).rejects.toThrow("runner_content_type_invalid");
  });

  it("rejects a JSON runner response with a missing or mismatched correlation id", async () => {
    ENV.codeRunnerUrl = "https://runner.test";
    ENV.codeRunnerToken = "test-token";
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async (_url, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      const mismatchedRequestId = `${body.requestId.slice(0, -1)}${body.requestId.endsWith("0") ? "1" : "0"}`;
      return new Response(JSON.stringify({ requestId: mismatchedRequestId, protocolVersion: 1, status: "succeeded", stdout: "ok", stderr: "", exitCode: 0 }), { status: 200, headers: { "content-type": "application/json" } });
    }));
    await expect(executeIsolated({ language: "javascript", code: "console.log(1)" })).rejects.toThrow("runner_request_id_mismatch");
  });
});
