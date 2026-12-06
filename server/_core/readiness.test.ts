import { describe, expect, it } from "vitest";
import { evaluateReadiness } from "./readiness";

describe("production readiness", () => {
  const complete = { database: true, malwareScanner: true, codeRunner: true, outboxWorker: true };

  it("requires scanner, runner, and worker gates in production", () => {
    expect(evaluateReadiness({ production: true, checks: { ...complete, malwareScanner: false } }).ready).toBe(false);
    expect(evaluateReadiness({ production: true, checks: { ...complete, codeRunner: false } }).ready).toBe(false);
    expect(evaluateReadiness({ production: true, checks: { ...complete, outboxWorker: false } }).ready).toBe(false);
  });

  it("is ready only when all production dependencies are configured", () => {
    expect(evaluateReadiness({ production: true, checks: complete })).toEqual({ ready: true, status: "ready" });
  });

  it("keeps local development usable with only a database", () => {
    expect(evaluateReadiness({ production: false, checks: { database: true, malwareScanner: false, codeRunner: false, outboxWorker: true } }).ready).toBe(true);
  });
});
