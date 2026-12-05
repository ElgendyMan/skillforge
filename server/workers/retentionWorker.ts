import { and, eq, isNull, lte, or } from "drizzle-orm";
import { auditLogs, fileAssets } from "../../drizzle/schema";
import { getDb } from "../db";
import { deleteStoredObject } from "../storageDeletion";

export async function processRetentionBatch(input: { batchSize?: number; dryRun?: boolean; actorUserId?: number; now?: Date } = {}) {
  const db = await getDb();
  if (!db) throw new Error("Database is unavailable.");
  const now = input.now ?? new Date();
  const batchSize = Math.min(100, Math.max(1, input.batchSize ?? 25));
  const rows = await db.select().from(fileAssets).where(and(
    lte(fileAssets.expiresAt, now),
    eq(fileAssets.legalHold, false),
    or(eq(fileAssets.deletionStatus, "not_due"), eq(fileAssets.deletionStatus, "pending"), eq(fileAssets.deletionStatus, "failed")),
  )).limit(batchSize);
  const report = { scanned: rows.length, deleted: 0, failed: 0, skipped: 0, dryRun: Boolean(input.dryRun) };
  for (const asset of rows) {
    if (input.dryRun) continue;
    const claimed = await db.update(fileAssets).set({ deletionStatus: "processing", deletionAttempts: asset.deletionAttempts + 1 }).where(and(eq(fileAssets.id, asset.id), eq(fileAssets.legalHold, false), or(eq(fileAssets.deletionStatus, "not_due"), eq(fileAssets.deletionStatus, "pending"), eq(fileAssets.deletionStatus, "failed"))));
    if (!claimed[0].affectedRows) { report.skipped += 1; continue; }
    try {
      const beforeDelete = await db.select({ legalHold: fileAssets.legalHold, deletionStatus: fileAssets.deletionStatus }).from(fileAssets).where(eq(fileAssets.id, asset.id)).limit(1);
      if (!beforeDelete[0] || beforeDelete[0].legalHold || beforeDelete[0].deletionStatus !== "processing") { report.skipped += 1; continue; }
      await deleteStoredObject(asset.storageKey);
      await db.update(fileAssets).set({ deletionStatus: "deleted", deletedAt: new Date(), deletionErrorCode: null }).where(and(eq(fileAssets.id, asset.id), eq(fileAssets.legalHold, false), eq(fileAssets.deletionStatus, "processing")));
      await db.insert(auditLogs).values({ actorUserId: input.actorUserId ?? null, action: "file.deleted_by_retention", entityType: "file_asset", entityId: asset.id, detail: "storage_delete_confirmed" });
      report.deleted += 1;
    } catch (error) {
      const code = (error instanceof Error ? error.message : "storage_delete_failed").slice(0, 120);
      await db.update(fileAssets).set({ deletionStatus: "failed", deletionErrorCode: code }).where(and(eq(fileAssets.id, asset.id), eq(fileAssets.deletionStatus, "processing")));
      await db.insert(auditLogs).values({ actorUserId: input.actorUserId ?? null, action: "file.retention_delete_failed", entityType: "file_asset", entityId: asset.id, detail: code });
      report.failed += 1;
    }
  }
  return report;
}
