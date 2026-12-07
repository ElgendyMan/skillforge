import { and, asc, eq, gt, isNull, lte, lt, or } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { outboxEvents } from "../drizzle/schema";
import { getDb } from "./db";

type OutboxExecutor = { insert(...args: any[]): any };

export type OutboxPayload = Record<string, string | number | boolean | null>;
export type OutboxEventType =
  | "attempt.submitted"
  | "review.decision_recorded"
  | "file.uploaded"
  | "file.expired"
  | "code.execution.requested";

const MAX_ATTEMPTS = 8;
const LEASE_MS = 30_000;
const MAX_ERROR_LENGTH = 160;

export async function enqueueOutbox(input: {
  aggregateType: string;
  aggregateId: number;
  eventType: OutboxEventType;
  payload: OutboxPayload;
  idempotencyKey: string;
  schemaVersion?: number;
}, executor?: OutboxExecutor) {
  const db = executor ?? await getDb();
  if (!db) throw new Error("Database is unavailable.");
  const dbExecutor = db as unknown as NonNullable<Awaited<ReturnType<typeof getDb>>>;
  const eventId = randomUUID();
  await db.insert(outboxEvents).values({
    eventId,
    aggregateType: input.aggregateType,
    aggregateId: input.aggregateId,
    eventType: input.eventType,
    schemaVersion: input.schemaVersion ?? 1,
    payload: input.payload,
    idempotencyKey: input.idempotencyKey,
    status: "pending",
    availableAt: new Date(),
  }).onDuplicateKeyUpdate({ set: { updatedAt: new Date() } });
  // A re-enqueue of a dead-lettered event must be allowed to become pending
  // again (for example after a supervisor requests a file rescan). Delivered or
  // in-flight events are left untouched. MySQL evaluates ON DUPLICATE assignments
  // in order, so reset explicitly instead of relying on expression ordering.
  const existing = await dbExecutor.select({ id: outboxEvents.id, status: outboxEvents.status }).from(outboxEvents).where(eq(outboxEvents.idempotencyKey, input.idempotencyKey)).limit(1);
  if (existing[0]?.status === "dead") {
    await dbExecutor.update(outboxEvents).set({ status: "pending", attemptCount: 0, lastErrorCode: null, availableAt: new Date() }).where(eq(outboxEvents.id, existing[0].id));
  }
  return eventId;
}

export async function claimOutboxEvent(workerId: string) {
  const db = await getDb();
  if (!db) return undefined;
  const now = new Date();
  const candidate = await db.select().from(outboxEvents).where(and(
    or(eq(outboxEvents.status, "pending"), eq(outboxEvents.status, "retry"), and(eq(outboxEvents.status, "processing"), or(isNull(outboxEvents.leaseExpiresAt), lt(outboxEvents.leaseExpiresAt, now)))),
    lte(outboxEvents.availableAt, now),
  )).orderBy(asc(outboxEvents.availableAt), asc(outboxEvents.id)).limit(1);
  if (!candidate[0]) return undefined;
  const leaseExpiresAt = new Date(Date.now() + LEASE_MS);
  // lockedBy carries both the worker identity and a per-claim fencing token.
  // A reused PID/worker name can therefore never finalize an older lease.
  const leaseToken = `${workerId}:${randomUUID()}`;
  const claimed = await db.update(outboxEvents).set({ status: "processing", lockedAt: now, lockedBy: leaseToken, leaseExpiresAt, attemptCount: candidate[0].attemptCount + 1 }).where(and(
    eq(outboxEvents.id, candidate[0].id),
    or(eq(outboxEvents.status, "pending"), eq(outboxEvents.status, "retry"), and(eq(outboxEvents.status, "processing"), or(isNull(outboxEvents.leaseExpiresAt), lt(outboxEvents.leaseExpiresAt, now)))),
  ));
  if (!claimed[0].affectedRows) return undefined;
  const rows = await db.select().from(outboxEvents).where(eq(outboxEvents.id, candidate[0].id)).limit(1);
  return rows[0];
}

export async function markOutboxDelivered(id: number, leaseToken: string) {
  const db = await getDb();
  if (!db) throw new Error("Database is unavailable.");
  await db.update(outboxEvents).set({ status: "delivered", deliveredAt: new Date(), lockedBy: null, leaseExpiresAt: null, lastErrorCode: null }).where(and(eq(outboxEvents.id, id), eq(outboxEvents.status, "processing"), eq(outboxEvents.lockedBy, leaseToken), gt(outboxEvents.leaseExpiresAt, new Date())));
}

export async function markOutboxRetry(id: number, leaseToken: string, errorCode: string, attemptCount: number) {
  const db = await getDb();
  if (!db) throw new Error("Database is unavailable.");
  const dead = attemptCount >= MAX_ATTEMPTS;
  const delayMs = Math.min(15 * 60_000, 1_000 * (2 ** Math.min(attemptCount, 10)) + Math.floor(Math.random() * 1_000));
  await db.update(outboxEvents).set({ status: dead ? "dead" : "retry", availableAt: new Date(Date.now() + delayMs), lockedBy: null, leaseExpiresAt: null, lastErrorCode: errorCode.slice(0, MAX_ERROR_LENGTH) }).where(and(eq(outboxEvents.id, id), eq(outboxEvents.status, "processing"), eq(outboxEvents.lockedBy, leaseToken)));
}

export function sanitizeOutboxError(error: unknown) {
  return (error instanceof Error ? error.message : "outbox_handler_failed").replace(/[\r\n\t]/g, " ").slice(0, MAX_ERROR_LENGTH);
}

export const OUTBOX_POLICY = { maxAttempts: MAX_ATTEMPTS, leaseMs: LEASE_MS } as const;
