import { createHash, randomUUID } from "node:crypto";
import { ENV } from "./_core/env";

export const SUPPORTED_RUNNER_LANGUAGES = ["javascript", "typescript", "python", "go", "rust", "java"] as const;
export type RunnerLanguage = (typeof SUPPORTED_RUNNER_LANGUAGES)[number];
export type ExecutionResult = { requestId: string; status: "succeeded" | "failed" | "timed_out"; stdout: string; stderr: string; exitCode: number | null; durationMs: number };

const MAX_CODE = 50_000;
const MAX_OUTPUT = 20_000;
const limits = { cpuMs: 5_000, memoryMb: 128, pids: 32, outputBytes: MAX_OUTPUT, network: false } as const;

function normalizeLanguage(language: string): RunnerLanguage {
  const value = language.trim().toLowerCase();
  const aliases: Record<string, RunnerLanguage> = { javascript: "javascript", js: "javascript", typescript: "typescript", ts: "typescript", python: "python", python3: "python", go: "go", rust: "rust", java: "java" };
  const normalized = aliases[value];
  if (!normalized) throw new Error("language_not_allowed");
  return normalized;
}

export async function executeIsolated(input: { language: string; code: string; stdin?: string | null }): Promise<ExecutionResult> {
  if (!ENV.codeRunnerUrl) throw new Error("CODE_RUNNER_URL is not configured");
  if (input.code.length > MAX_CODE) throw new Error("code_too_large");
  const language = normalizeLanguage(input.language);
  const requestId = randomUUID();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), limits.cpuMs + 2_000);
  const started = Date.now();
  try {
    const response = await fetch(`${ENV.codeRunnerUrl.replace(/\/$/, "")}/v1/execute`, {
      method: "POST",
      signal: controller.signal,
      headers: { "Content-Type": "application/json", ...(ENV.codeRunnerToken ? { Authorization: `Bearer ${ENV.codeRunnerToken}` } : {}) },
      body: JSON.stringify({ requestId, language, code: input.code, stdin: input.stdin ?? "", limits }),
    });
    if (!response.ok) throw new Error(`runner_http_${response.status}`);
    const body = await response.json() as Partial<ExecutionResult>;
    return {
      requestId,
      status: body.status === "timed_out" ? "timed_out" : body.status === "succeeded" ? "succeeded" : "failed",
      stdout: String(body.stdout ?? "").slice(0, MAX_OUTPUT), stderr: String(body.stderr ?? "").slice(0, MAX_OUTPUT),
      exitCode: typeof body.exitCode === "number" ? body.exitCode : null, durationMs: Math.max(0, Date.now() - started),
    };
  } catch (error) {
    if ((error as Error).name === "AbortError") return { requestId, status: "timed_out", stdout: "", stderr: "Execution timed out.", exitCode: null, durationMs: Date.now() - started };
    throw error;
  } finally { clearTimeout(timer); }
}

export function hashCode(code: string) { return createHash("sha256").update(code).digest("hex"); }
export { limits as RUNNER_LIMITS };
