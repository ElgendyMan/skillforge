import type { Express, Response } from "express";
import { ENV } from "./env";

export function normalizeStorageProxyKey(value: string | string[] | undefined) {
  const key = Array.isArray(value) ? value.join("/") : value;
  const normalized = key?.replace(/^\/+/, "") || null;
  if (!normalized || normalized.includes("\\") || normalized.split("/").some(part => part === "..")) return null;
  return normalized;
}

async function redirectToForge(key: string, res: Response) {
  if (!ENV.forgeApiUrl || !ENV.forgeApiKey) {
    res.status(500).send("Storage proxy not configured");
    return;
  }
  try {
    const forgeUrl = new URL("v1/storage/presign/get", ENV.forgeApiUrl.replace(/\/+$/, "") + "/");
    forgeUrl.searchParams.set("path", key);
    const forgeResp = await fetch(forgeUrl, { headers: { Authorization: `Bearer ${ENV.forgeApiKey}` } });
    if (!forgeResp.ok) {
      console.error(`[StorageProxy] forge status=${forgeResp.status}`);
      res.status(502).send("Storage backend error");
      return;
    }
    const body = await forgeResp.json() as { url?: string };
    if (!body.url) { res.status(502).send("Empty signed URL from backend"); return; }
    res.set("Cache-Control", "public, max-age=300");
    res.set("X-Content-Type-Options", "nosniff");
    res.redirect(307, body.url);
  } catch (error) {
    console.error("[StorageProxy] public logo failed", error instanceof Error ? error.message : "unknown");
    res.status(502).send("Storage proxy error");
  }
}

export function registerStorageProxy(app: Express) {
  // Private evidence/recordings must only be reached through file.secureAccess.
  // Keeping this route explicit prevents storageKey possession from becoming auth.
  app.get("/manus-storage/*key", (_req, res) => {
    res.status(403).send("Private storage access requires authorization.");
  });

  // Public branding is deliberately isolated under a non-sensitive prefix.
  app.get("/public-storage/*key", async (req, res) => {
    const key = normalizeStorageProxyKey((req.params as { key?: string | string[] }).key);
    if (!key || !key.startsWith("public/companies/")) {
      res.status(404).send("Not found");
      return;
    }
    await redirectToForge(key, res);
  });
}
