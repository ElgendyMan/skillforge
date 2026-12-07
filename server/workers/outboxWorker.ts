import { and, count, eq } from "drizzle-orm";
import { auditLogs, codeReviewComments, companyMembers, fileAssets, notifications, testAttempts, tests, users } from "../../drizzle/schema";
import { getDb } from "../db";
import { deliverEmail } from "../email";
import { claimOutboxEvent, markOutboxDelivered, markOutboxRetry, sanitizeOutboxError } from "../outbox";
import { scanBytes } from "../malware-scanner";
import { storageGetSignedUrl } from "../storage";

const MAX_DOWNLOAD_BYTES = 10 * 1024 * 1024;

async function downloadObject(storageKey: string) {
  const url = await storageGetSignedUrl(storageKey);
  const response = await fetch(url, { redirect: "error" });
  if (!response.ok || !response.body) throw new Error(`storage_download_${response.status}`);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_DOWNLOAD_BYTES) { await reader.cancel(); throw new Error("storage_download_too_large"); }
    chunks.push(value);
  }
  return Buffer.concat(chunks.map(chunk => Buffer.from(chunk)));
}

async function handleAttemptSubmitted(payload: Record<string, string | number | boolean | null>) {
  const db = await getDb();
  if (!db) throw new Error("Database is unavailable.");
  const attemptId = Number(payload.attemptId);
  const attempt = await db.select({ attempt: testAttempts, test: tests }).from(testAttempts).innerJoin(tests, eq(testAttempts.testId, tests.id)).where(eq(testAttempts.id, attemptId)).limit(1);
  if (!attempt[0]) throw new Error("attempt_not_found");
  const members = await db.select({ userId: companyMembers.userId, email: users.email }).from(companyMembers).innerJoin(users, eq(companyMembers.userId, users.id)).where(eq(companyMembers.companyId, attempt[0].test.companyId));
  for (const member of members) {
    const notificationKey = `attempt-submitted-${attemptId}-${member.userId}`;
    await db.insert(notifications).values({ userId: member.userId, type: "attempt_submitted", title: "New assessment submission", content: "A candidate submitted a technical assessment and it is ready for review.", notificationKey, emailStatus: "queued" }).onDuplicateKeyUpdate({ set: { notificationKey } });
    const emailStatus = await deliverEmail({ to: member.email, subject: "New SkillForge assessment submission", text: "A candidate submitted a technical assessment and it is ready for review in SkillForge.", idempotencyKey: notificationKey });
    await db.update(notifications).set({ emailStatus }).where(and(eq(notifications.notificationKey, notificationKey), eq(notifications.userId, member.userId)));
  }
}

async function handleReviewDecision(payload: Record<string, string | number | boolean | null>) {
  const db = await getDb();
  if (!db) throw new Error("Database is unavailable.");
  const attemptId = Number(payload.attemptId);
  const attempt = await db.select({ attempt: testAttempts, email: users.email }).from(testAttempts).innerJoin(users, eq(testAttempts.candidateId, users.id)).where(eq(testAttempts.id, attemptId)).limit(1);
  if (!attempt[0]) throw new Error("attempt_not_found");
  const decision = String(payload.decision);
  const notificationKey = `status-changed-attempt-${attemptId}-${decision}`;
  await db.insert(notifications).values({ userId: attempt[0].attempt.candidateId, type: "status_changed", title: "Application status updated", content: `Your assessment application is now ${decision}.`, notificationKey, emailStatus: "queued" }).onDuplicateKeyUpdate({ set: { notificationKey } });
  const emailStatus = await deliverEmail({ to: attempt[0].email, subject: "Your SkillForge application status changed", text: `Your assessment application is now ${decision}.`, idempotencyKey: notificationKey });
  await db.update(notifications).set({ emailStatus }).where(and(eq(notifications.notificationKey, notificationKey), eq(notifications.userId, attempt[0].attempt.candidateId)));
  if (decision === "accepted" || decision === "rejected") {
    const [feedback] = await db.select({ value: count() }).from(codeReviewComments).where(eq(codeReviewComments.attemptId, attemptId)).limit(1);
    const feedbackCount = Number(feedback?.value ?? 0);
    if (feedbackCount > 0) {
      const feedbackKey = `feedback-published-attempt-${attemptId}`;
      await db.insert(notifications).values({ userId: attempt[0].attempt.candidateId, type: "feedback_published", title: "تم نشر ملاحظات على الكود", content: "ملاحظات مراجعة الكود أصبحت متاحة في صفحة حالة محاولاتك.", notificationKey: feedbackKey, emailStatus: "not_configured" }).onDuplicateKeyUpdate({ set: { notificationKey: feedbackKey } });
    }
  }
}

async function handleFileUploaded(payload: Record<string, string | number | boolean | null>) {
  const db = await getDb();
  if (!db) throw new Error("Database is unavailable.");
  const assetId = Number(payload.assetId);
  const asset = await db.select().from(fileAssets).where(eq(fileAssets.id, assetId)).limit(1);
  if (!asset[0]) throw new Error("asset_not_found");
  if (asset[0].securityStatus !== "pending" && asset[0].securityStatus !== "rejected") return;
  await db.update(fileAssets).set({ securityStatus: "pending", scannerAttempts: asset[0].scannerAttempts + 1 }).where(and(eq(fileAssets.id, assetId), eq(fileAssets.securityStatus, "pending")));
  const data = await downloadObject(asset[0].storageKey);
  const scan = await scanBytes(data);
  const securityStatus = scan.verdict === "clean" ? "available" : "quarantined";
  await db.update(fileAssets).set({ securityStatus, scannerProvider: scan.provider, scannerVerdict: scan.verdict, scannedAt: new Date(), scannerErrorCode: null }).where(eq(fileAssets.id, assetId));
}

async function handleEvent(event: { eventType: string; payload: Record<string, string | number | boolean | null> }) {
  if (event.eventType === "attempt.submitted") return handleAttemptSubmitted(event.payload);
  if (event.eventType === "review.decision_recorded") return handleReviewDecision(event.payload);
  if (event.eventType === "file.uploaded") return handleFileUploaded(event.payload);
  if (event.eventType === "file.expired") return;
  if (event.eventType === "code.execution.requested") return;
  throw new Error("outbox_event_type_unsupported");
}

export async function processOutboxOnce(workerId = `outbox-${process.pid}`) {
  const event = await claimOutboxEvent(workerId);
  if (!event) return { processed: false as const };
  const leaseToken = event.lockedBy;
  if (!leaseToken) return { processed: false as const };
  try {
    await handleEvent({ eventType: event.eventType, payload: event.payload });
    await markOutboxDelivered(event.id, leaseToken);
    return { processed: true as const, eventId: event.eventId, status: "delivered" as const };
  } catch (error) {
    const code = sanitizeOutboxError(error);
    await markOutboxRetry(event.id, leaseToken, code, event.attemptCount);
    const db = await getDb();
    if (db) await db.insert(auditLogs).values({ actorUserId: null, action: event.attemptCount >= 8 ? "outbox.dead_lettered" : "outbox.retry_scheduled", entityType: "outbox_event", entityId: event.id, detail: code });
    return { processed: true as const, eventId: event.eventId, status: event.attemptCount >= 8 ? "dead" as const : "retry" as const };
  }
}

export async function runOutboxWorker(input: { pollMs?: number; concurrency?: number; signal?: AbortSignal } = {}) {
  const pollMs = Math.max(250, input.pollMs ?? 1_000);
  const concurrency = Math.max(1, Math.min(10, input.concurrency ?? 2));
  while (!input.signal?.aborted) {
    const results = await Promise.allSettled(Array.from({ length: concurrency }, () => processOutboxOnce()));
    const processed = results.some(result => result.status === "fulfilled" && result.value.processed);
    if (!processed) await new Promise(resolve => setTimeout(resolve, pollMs));
  }
}
