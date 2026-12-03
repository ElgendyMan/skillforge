import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { ENV } from "./_core/env";

export const SUPPORTED_RUNNER_LANGUAGES = ["javascript", "typescript", "python", "go", "rust", "java"] as const;
export type RunnerLanguage = (typeof SUPPORTED_RUNNER_LANGUAGES)[number];
export type ExecutionResult = { requestId: string; status: "succeeded" | "failed" | "timed_out"; stdout: string; stderr: string; exitCode: number | null; durationMs: number };

const MAX_CODE = 50_000;
const MAX_OUTPUT = 20_000;
const MAX_RESPONSE_BYTES = 48_000;
const RUNNER_PROTOCOL_VERSION = 1;
const limits = { cpuMs: 5_000, memoryMb: 128, pids: 32, outputBytes: MAX_OUTPUT, network: false } as const;
const runnerResponseSchema = z.object({
  requestId: z.string().uuid(),
  protocolVersion: z.literal(RUNNER_PROTOCOL_VERSION),
  status: z.enum(["succeeded", "failed", "timed_out"]),
  stdout: z.string().max(MAX_OUTPUT).optional().default(""),
  stderr: z.string().max(MAX_OUTPUT).optional().default(""),
  exitCode: z.number().int().nullable().optional().default(null),
});

function runnerEndpoint() {
  if (!ENV.codeRunnerUrl) throw new Error("CODE_RUNNER_URL is not configured");
  const endpoint = new URL(ENV.codeRunnerUrl);
  if (ENV.isProduction && endpoint.protocol !== "https:") throw new Error("runner_https_required");
  if (!ENV.codeRunnerToken) throw new Error("CODE_RUNNER_TOKEN is not configured");
  endpoint.pathname = `${endpoint.pathname.replace(/\/$/, "")}/v1/execute`;
  return endpoint;
}

function normalizeLanguage(language: string): RunnerLanguage {
  const value = language.trim().toLowerCase();
  const aliases: Record<string, RunnerLanguage> = { javascript: "javascript", js: "javascript", typescript: "typescript", ts: "typescript", python: "python", python3: "python", go: "go", rust: "rust", java: "java" };
  const normalized = aliases[value];
  if (!normalized) throw new Error("language_not_allowed");
  return normalized;
}

async function readBoundedJson(response: Response) {
  const declaredLength = Number(response.headers.get("content-length") ?? 0);
  if (declaredLength > MAX_RESPONSE_BYTES) throw new Error("runner_response_too_large");
  const reader = response.body?.getReader();
  if (!reader) throw new Error("runner_empty_response");
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_RESPONSE_BYTES) { await reader.cancel(); throw new Error("runner_response_too_large"); }
    chunks.push(value);
  }
  return JSON.parse(Buffer.concat(chunks.map(chunk => Buffer.from(chunk))).toString("utf8"));
}

export async function executeIsolated(input: { language: string; code: string; stdin?: string | null }): Promise<ExecutionResult> {
  const endpoint = runnerEndpoint();
  if (input.code.length > MAX_CODE) throw new Error("code_too_large");
  const language = normalizeLanguage(input.language);
  const requestId = randomUUID();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), limits.cpuMs + 2_000);
  const started = Date.now();
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      redirect: "error",
      signal: controller.signal,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${ENV.codeRunnerToken}`, "X-Request-Id": requestId },
      body: JSON.stringify({ requestId, protocolVersion: RUNNER_PROTOCOL_VERSION, language, code: input.code, stdin: input.stdin ?? "", limits }),
    });
    if (!response.ok) throw new Error(`runner_http_${response.status}`);
    const contentType = response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
    if (contentType !== "application/json") throw new Error("runner_content_type_invalid");
    const parsed = runnerResponseSchema.safeParse(await readBoundedJson(response));
    if (!parsed.success) throw new Error("runner_response_invalid");
    if (parsed.data.requestId !== requestId) throw new Error("runner_request_id_mismatch");
    return {
      requestId,
      status: parsed.data.status,
      stdout: parsed.data.stdout.slice(0, MAX_OUTPUT),
      stderr: parsed.data.stderr.slice(0, MAX_OUTPUT),
      exitCode: parsed.data.exitCode,
      durationMs: Math.max(0, Date.now() - started),
    };
  } catch (error) {
    if ((error as Error).name === "AbortError") return { requestId, status: "timed_out", stdout: "", stderr: "Execution timed out.", exitCode: null, durationMs: Date.now() - started };
    throw error;
  } finally { clearTimeout(timer); }
}

export function hashCode(code: string) { return createHash("sha256").update(code).digest("hex"); }
export { limits as RUNNER_LIMITS };
