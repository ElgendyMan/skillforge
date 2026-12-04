import { createHash } from "node:crypto";
import { eq, lt, sql } from "drizzle-orm";
import { rateLimitBuckets } from "../drizzle/schema";
import { getDb } from "./db";

export type RateLimitResult = { allowed: boolean; remaining: number; retryAfterSeconds: number };

function opaqueKey(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

export async function consumeSharedRateLimit(input: { namespace: string; subject: string; limit: number; windowMs: number; cost?: number; now?: Date }): Promise<RateLimitResult> {
  const db = await getDb();
  if (!db) throw new Error("rate_limit_store_unavailable");
  const now = input.now ?? new Date();
  const windowStartMs = Math.floor(now.getTime() / input.windowMs) * input.windowMs;
  const windowStartedAt = new Date(windowStartMs);
  const expiresAt = new Date(windowStartMs + input.windowMs);
  const bucketKey = `${input.namespace}:${opaqueKey(input.subject)}:${windowStartMs}`;
  const cost = Math.max(1, Math.floor(input.cost ?? 1));
  await db.insert(rateLimitBuckets).values({ bucketKey, windowStartedAt, requestCount: cost, expiresAt }).onDuplicateKeyUpdate({ set: { requestCount: sql`${rateLimitBuckets.requestCount} + ${cost}`, updatedAt: now } });
  const row = await db.select({ requestCount: rateLimitBuckets.requestCount, expiresAt: rateLimitBuckets.expiresAt }).from(rateLimitBuckets).where(eq(rateLimitBuckets.bucketKey, bucketKey)).limit(1);
  if (!row[0]) throw new Error("rate_limit_store_inconsistent");
  const used = Number(row[0].requestCount);
  const allowed = used <= input.limit;
  return { allowed, remaining: Math.max(0, input.limit - used), retryAfterSeconds: Math.max(1, Math.ceil((row[0].expiresAt.getTime() - now.getTime()) / 1000)) };
}

export async function purgeExpiredRateLimitBuckets(now = new Date()) {
  const db = await getDb();
  if (!db) throw new Error("rate_limit_store_unavailable");
  const result = await db.delete(rateLimitBuckets).where(lt(rateLimitBuckets.expiresAt, now));
  return Number(result[0]?.affectedRows ?? 0);
}

export const RATE_LIMIT_POLICIES = {
  codeExecution: { limit: 10, windowMs: 60_000, costPerRequest: 1 },
  fileUpload: { limit: 20, windowMs: 60_000, costPerRequest: 1 },
  attemptMutation: { limit: 12, windowMs: 60_000, costPerRequest: 1 },
} as const;
