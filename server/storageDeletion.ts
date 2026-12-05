import { ENV } from "./_core/env";

const MAX_PROVIDER_ERROR = 160;

export async function deleteStoredObject(storageKey: string) {
  const endpoint = process.env.STORAGE_DELETE_URL;
  if (!endpoint) throw new Error("storage_delete_provider_unconfigured");
  if (!storageKey || storageKey.includes("..") || storageKey.startsWith("/")) throw new Error("storage_key_invalid");
  const response = await fetch(endpoint, {
    method: "POST",
    redirect: "error",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${ENV.forgeApiKey}` },
    body: JSON.stringify({ storageKey }),
  });
  if (response.status === 404) return { deleted: true, provider: "storage-delete" };
  if (!response.ok) {
    const error = (await response.text().catch(() => "storage_delete_failed")).replace(/[\r\n\t]/g, " ").slice(0, MAX_PROVIDER_ERROR);
    throw new Error(`storage_delete_${response.status}:${error}`);
  }
  return { deleted: true, provider: "storage-delete" };
}
