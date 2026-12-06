import { ENV } from "./_core/env";

const MAX_PROVIDER_ERROR = 160;
const MAX_RESPONSE_BYTES = 64 * 1024;
const DEFAULT_TIMEOUT_MS = 8_000;

function isAllowedDeleteEndpoint(value: string) {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") return false;
    const allowedHosts = (process.env.STORAGE_DELETE_ALLOWED_HOSTS ?? "").split(",").map(host => host.trim()).filter(Boolean);
    return allowedHosts.length > 0 && allowedHosts.includes(url.host);
  } catch {
    return false;
  }
}

export function storageDeleteProviderConfig(env: NodeJS.ProcessEnv = process.env) {
  const endpoint = env.STORAGE_DELETE_URL ?? "";
  const allowedHosts = (env.STORAGE_DELETE_ALLOWED_HOSTS ?? "").split(",").map(host => host.trim()).filter(Boolean);
  return { endpoint, allowedHosts, valid: Boolean(endpoint) && endpoint.startsWith("https://") && allowedHosts.length > 0 && (() => { try { return allowedHosts.includes(new URL(endpoint).host); } catch { return false; } })() };
}

async function readBoundedError(response: Response) {
  const contentLength = Number(response.headers.get("content-length") ?? 0);
  if (contentLength > MAX_RESPONSE_BYTES) return "provider_response_too_large";
  const reader = response.body?.getReader();
  if (!reader) return "storage_delete_failed";
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (total <= MAX_RESPONSE_BYTES) {
    const next = await reader.read();
    if (next.done) break;
    total += next.value.byteLength;
    if (total > MAX_RESPONSE_BYTES) return "provider_response_too_large";
    chunks.push(next.value);
  }
  return Buffer.concat(chunks.map(chunk => Buffer.from(chunk))).toString("utf8").replace(/[\r\n\t]/g, " ").slice(0, MAX_PROVIDER_ERROR) || "storage_delete_failed";
}

export async function deleteStoredObject(storageKey: string) {
  const endpoint = process.env.STORAGE_DELETE_URL;
  if (!endpoint) throw new Error("storage_delete_provider_unconfigured");
  if (!isAllowedDeleteEndpoint(endpoint)) throw new Error("storage_delete_provider_invalid");
  if (!storageKey || storageKey.includes("..") || storageKey.startsWith("/") || storageKey.length > 600) throw new Error("storage_key_invalid");
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), Number(process.env.STORAGE_DELETE_TIMEOUT_MS ?? DEFAULT_TIMEOUT_MS));
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      redirect: "error",
      signal: controller.signal,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${ENV.forgeApiKey}` },
      body: JSON.stringify({ storageKey }),
    });
    if (response.status === 404) throw new Error("storage_delete_provider_not_found");
    if (!response.ok) { await readBoundedError(response); throw new Error(`storage_delete_provider_${response.status}`); }
    return { deleted: true, provider: "storage-delete" };
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("storage_delete_provider_")) throw error;
    if (error instanceof Error && error.name === "AbortError") throw new Error("storage_delete_provider_timeout");
    throw new Error("storage_delete_provider_unavailable");
  } finally {
    clearTimeout(timeout);
  }
}

export { MAX_RESPONSE_BYTES };
