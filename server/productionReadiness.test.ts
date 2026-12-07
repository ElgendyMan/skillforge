import { and, eq, like } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import {
  accommodations,
  appeals,
  attemptQuestionSnapshots,
  attemptSectionSnapshots,
  auditLogs,
  fileAssets,
  notifications,
  outboxEvents,
  reviews,
  testAttempts,
  tests,
  users,
} from "../drizzle/schema";
import { appRouter } from "./routers";
import { getDb } from "./db";
import type { TrpcContext } from "./_core/context";
import { collectTestDraftIssues, isHttpUrl } from "./routers/hiring";
import { enqueueOutbox } from "./outbox";

function contextFor(user: typeof users.$inferSelect): TrpcContext {
  return {
    user,
    req: { protocol: "http", headers: { "x-skillforge-mock-role": user.role } } as TrpcContext["req"],
    res: { clearCookie: () => undefined } as TrpcContext["res"],
  };
}

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanup.length) {
    const task = cleanup.pop();
    if (task) await task().catch(() => undefined);
  }
});

describe("production readiness regressions", () => {
  it("rejects javascript: URLs in candidate and company profiles", async () => {
    const db = await getDb();
    expect(db).toBeTruthy();
    if (!db) return;
    const mockUsers = await db.select().from(users).where(like(users.openId, "sf-mock-%"));
    const candidate = mockUsers.find(user => user.openId === "sf-mock-candidate");
    const company = mockUsers.find(user => user.openId === "sf-mock-company");
    if (!candidate || !company) return;
    const candidateCaller = appRouter.createCaller(contextFor(candidate));
    const companyCaller = appRouter.createCaller(contextFor(company));

    await expect(
      candidateCaller.candidate.profile.save({
        headline: "Test",
        bio: "Test bio",
        skills: ["Test"],
        experience: [],
        portfolioLinks: [{ label: "bad", url: "javascript:alert(1)" }],
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      companyCaller.company.profile.update({
        name: "Test company",
        description: null,
        website: "javascript:alert(1)",
        industry: null,
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(isHttpUrl("https://example.com")).toBe(true);
    expect(isHttpUrl("javascript:alert(1)")).toBe(false);
  });

  it("rejects SVG logos before any storage write", async () => {
    const db = await getDb();
    expect(db).toBeTruthy();
    if (!db) return;
    const mockUsers = await db.select().from(users).where(like(users.openId, "sf-mock-%"));
    const company = mockUsers.find(user => user.openId === "sf-mock-company");
    if (!company) return;
    const companyCaller = appRouter.createCaller(contextFor(company));
    await expect(
      companyCaller.company.profile.uploadLogo({
        fileName: "logo.svg",
        mimeType: "image/svg+xml",
        dataBase64: Buffer.from("<svg><script>alert(1)</script></svg>").toString("base64"),
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("blocks file uploads after submission and rejects category/MIME mismatches", async () => {
    const db = await getDb();
    expect(db).toBeTruthy();
    if (!db) return;
    const mockUsers = await db.select().from(users).where(like(users.openId, "sf-mock-%"));
    const candidate = mockUsers.find(user => user.openId === "sf-mock-candidate");
    if (!candidate) return;
    const candidateCaller = appRouter.createCaller(contextFor(candidate));
    const attempts = await candidateCaller.candidate.attempts.list();
    const submitted = attempts.find(row => row.attempt.state === "submitted");
    if (submitted) {
      await expect(
        candidateCaller.files.upload({
          attemptId: submitted.attempt.id,
          category: "evidence",
          fileName: "late.txt",
          mimeType: "text/plain",
          dataBase64: Buffer.from("late evidence").toString("base64"),
        })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    const inProgress = attempts.find(row => row.attempt.state === "in_progress");
    if (inProgress) {
      await expect(
        candidateCaller.files.upload({
          attemptId: inProgress.attempt.id,
          category: "camera_recording",
          fileName: "fake.txt",
          mimeType: "text/plain",
          dataBase64: Buffer.from("not a video").toString("base64"),
        })
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
  });

  it("expires stale attempts on candidate reads and resumes a technical pause with extra time", async () => {
    const db = await getDb();
    expect(db).toBeTruthy();
    if (!db) return;
    const mockUsers = await db.select().from(users).where(like(users.openId, "sf-mock-%"));
    const candidate = mockUsers.find(user => user.openId === "sf-mock-candidate");
    if (!candidate) return;
    const published = await db.select().from(tests).where(eq(tests.status, "published")).limit(1);
    if (!published[0]) return;
    const candidateCaller = appRouter.createCaller(contextFor(candidate));

    const expiredAttemptId = Number(
      (
        await db.insert(testAttempts).values({
          testId: published[0].id,
          candidateId: candidate.id,
          state: "in_progress",
          expiresAt: new Date(Date.now() - 60_000),
        })
      )[0].insertId
    );
    cleanup.push(async () => {
      await db.delete(testAttempts).where(eq(testAttempts.id, expiredAttemptId));
    });
    const listed = await candidateCaller.candidate.attempts.list();
    expect(listed.find(row => row.attempt.id === expiredAttemptId)?.attempt.state).toBe("expired");

    const pausedAttemptId = Number(
      (
        await db.insert(testAttempts).values({
          testId: published[0].id,
          candidateId: candidate.id,
          state: "paused_for_technical_issue",
          pausedAt: new Date(Date.now() - 10 * 60_000),
          expiresAt: new Date(Date.now() + 5 * 60_000),
        })
      )[0].insertId
    );
    cleanup.push(async () => {
      await db.delete(testAttempts).where(eq(testAttempts.id, pausedAttemptId));
    });
    const before = await db.select().from(testAttempts).where(eq(testAttempts.id, pausedAttemptId)).limit(1);
    const resumed = await candidateCaller.candidate.attempts.resume({ attemptId: pausedAttemptId });
    expect(resumed.state).toBe("in_progress");
    expect(resumed.expiresAt.getTime()).toBeGreaterThan(before[0]!.expiresAt.getTime() + 8 * 60_000);
  });

  it("lets a reviewer save under-review then finalize, but not overwrite a final decision", async () => {
    const db = await getDb();
    expect(db).toBeTruthy();
    if (!db) return;
    const mockUsers = await db.select().from(users).where(like(users.openId, "sf-mock-%"));
    const candidate = mockUsers.find(user => user.openId === "sf-mock-candidate");
    const company = mockUsers.find(user => user.openId === "sf-mock-company");
    if (!candidate || !company) return;
    const companyId = await db.select({ id: tests.companyId }).from(tests).limit(1);
    if (!companyId[0]) return;
    const testId = Number(
      (
        await db.insert(tests).values({
          companyId: companyId[0].id,
          title: "Review lifecycle test",
          summary: "A test used only by the review lifecycle regression test.",
          field: "Testing",
          level: "junior",
          durationMinutes: 30,
          status: "published",
          proctoringMode: "optional",
        })
      )[0].insertId
    );
    const attemptId = Number(
      (
        await db.insert(testAttempts).values({
          testId,
          candidateId: candidate.id,
          state: "submitted",
          applicationStatus: "under review",
          expiresAt: new Date(Date.now() + 60_000),
        })
      )[0].insertId
    );
    cleanup.push(async () => {
      await db.delete(reviews).where(eq(reviews.attemptId, attemptId));
      await db.delete(auditLogs).where(and(eq(auditLogs.entityId, attemptId), eq(auditLogs.entityType, "attempt")));
      await db.delete(outboxEvents).where(and(eq(outboxEvents.aggregateId, attemptId), eq(outboxEvents.aggregateType, "attempt")));
      await db.delete(testAttempts).where(eq(testAttempts.id, attemptId));
      await db.delete(tests).where(eq(tests.id, testId));
    });
    const companyCaller = appRouter.createCaller(contextFor(company));
    await companyCaller.company.attempts.review({
      attemptId,
      score: 72,
      decision: "under review",
      rationale: "Needs a second technical review.",
    });
    await companyCaller.company.attempts.review({
      attemptId,
      score: 88,
      decision: "accepted",
      rationale: "Second review confirmed the answer quality.",
    });
    const finalAttempt = await db.select().from(testAttempts).where(eq(testAttempts.id, attemptId)).limit(1);
    expect(finalAttempt[0]?.applicationStatus).toBe("accepted");
    const finalReview = await db.select().from(reviews).where(eq(reviews.attemptId, attemptId)).limit(1);
    expect(finalReview[0]?.decision).toBe("accepted");
    await expect(
      companyCaller.company.attempts.review({
        attemptId,
        score: 10,
        decision: "rejected",
        rationale: "Trying to overwrite a final decision.",
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("lets supervisors resolve appeals and review accommodations with notifications", async () => {
    const db = await getDb();
    expect(db).toBeTruthy();
    if (!db) return;
    const mockUsers = await db.select().from(users).where(like(users.openId, "sf-mock-%"));
    const candidate = mockUsers.find(user => user.openId === "sf-mock-candidate");
    const supervisor = mockUsers.find(user => user.openId === "sf-mock-supervisor");
    const published = await db.select().from(tests).where(eq(tests.status, "published")).limit(1);
    if (!candidate || !supervisor || !published[0]) return;
    const attemptId = Number(
      (
        await db.insert(testAttempts).values({
          testId: published[0].id,
          candidateId: candidate.id,
          state: "submitted",
          applicationStatus: "rejected",
          expiresAt: new Date(Date.now() + 60_000),
        })
      )[0].insertId
    );
    const appealId = Number(
      (
        await db.insert(appeals).values({
          attemptId,
          candidateId: candidate.id,
          reason: "I believe the review missed the second part of my answer.",
        })
      )[0].insertId
    );
    const accommodationId = Number(
      (
        await db.insert(accommodations).values({
          candidateId: candidate.id,
          attemptId: null,
          type: "extra_time",
          details: "Requesting extra time for a documented need.",
        })
      )[0].insertId
    );
    cleanup.push(async () => {
      await db.delete(appeals).where(eq(appeals.id, appealId));
      await db.delete(accommodations).where(eq(accommodations.id, accommodationId));
      await db.delete(auditLogs).where(and(eq(auditLogs.entityId, appealId), eq(auditLogs.entityType, "appeal")));
      await db.delete(auditLogs).where(and(eq(auditLogs.entityId, accommodationId), eq(auditLogs.entityType, "accommodation")));
      await db.delete(notifications).where(like(notifications.notificationKey, `appeal-${appealId}-%`));
      await db.delete(notifications).where(like(notifications.notificationKey, `accommodation-${accommodationId}-%`));
      await db.delete(testAttempts).where(eq(testAttempts.id, attemptId));
    });
    const supervisorCaller = appRouter.createCaller(contextFor(supervisor));
    const appealList = await supervisorCaller.supervisor.appeals.list();
    expect(appealList.some(row => row.appeal.id === appealId)).toBe(true);
    await supervisorCaller.supervisor.appeals.resolve({
      appealId,
      status: "resolved",
      resolution: "Reviewed the second part and confirmed the decision.",
    });
    const resolvedAppeal = await db.select().from(appeals).where(eq(appeals.id, appealId)).limit(1);
    expect(resolvedAppeal[0]?.status).toBe("resolved");
    const accommodationList = await supervisorCaller.supervisor.accommodations.list();
    expect(accommodationList.some(row => row.accommodation.id === accommodationId)).toBe(true);
    await supervisorCaller.supervisor.accommodations.review({
      requestId: accommodationId,
      status: "approved",
    });
    const approved = await db.select().from(accommodations).where(eq(accommodations.id, accommodationId)).limit(1);
    expect(approved[0]?.status).toBe("approved");
    const notes = await db.select().from(notifications).where(like(notifications.notificationKey, `appeal-${appealId}-%`));
    expect(notes.length).toBeGreaterThan(0);
  });

  it("creates a retake only while attemptsAllowed allows it", async () => {
    const db = await getDb();
    expect(db).toBeTruthy();
    if (!db) return;
    const mockUsers = await db.select().from(users).where(like(users.openId, "sf-mock-%"));
    const candidate = mockUsers.find(user => user.openId === "sf-mock-candidate");
    if (!candidate) return;
    const companyId = await db.select({ id: tests.companyId }).from(tests).limit(1);
    if (!companyId[0]) return;
    const testId = Number(
      (
        await db.insert(tests).values({
          companyId: companyId[0].id,
          title: "Retake policy test",
          summary: "A test used only by the retake regression test.",
          field: "Testing",
          level: "junior",
          durationMinutes: 30,
          status: "published",
          proctoringMode: "none",
          attemptsAllowed: 2,
        })
      )[0].insertId
    );
    const firstAttemptId = Number(
      (
        await db.insert(testAttempts).values({
          testId,
          candidateId: candidate.id,
          state: "submitted",
          applicationStatus: "rejected",
          expiresAt: new Date(Date.now() - 60_000),
        })
      )[0].insertId
    );
    cleanup.push(async () => {
      const rows = await db.select({ id: testAttempts.id }).from(testAttempts).where(eq(testAttempts.testId, testId));
      for (const row of rows) {
        await db.delete(attemptQuestionSnapshots).where(eq(attemptQuestionSnapshots.attemptId, row.id));
        await db.delete(attemptSectionSnapshots).where(eq(attemptSectionSnapshots.attemptId, row.id));
      }
      await db.delete(testAttempts).where(eq(testAttempts.testId, testId));
      await db.delete(tests).where(eq(tests.id, testId));
    });
    const candidateCaller = appRouter.createCaller(contextFor(candidate));
    const started = await candidateCaller.candidate.attempts.start({ testId });
    expect(started.id).not.toBe(firstAttemptId);
    expect(started.attemptNumber).toBe(2);
    expect(started.state).toBe("in_progress");
    await db.update(testAttempts).set({ state: "submitted", applicationStatus: "under review" }).where(eq(testAttempts.id, started.id));
    const exhausted = await candidateCaller.candidate.attempts.start({ testId });
    expect(exhausted.attemptsExhausted).toBe(true);
    expect(exhausted.id).toBe(started.id);
  });

  it("requeues a dead-lettered outbox event and rescans a quarantined file", async () => {
    const db = await getDb();
    expect(db).toBeTruthy();
    if (!db) return;
    const mockUsers = await db.select().from(users).where(like(users.openId, "sf-mock-%"));
    const candidate = mockUsers.find(user => user.openId === "sf-mock-candidate");
    const supervisor = mockUsers.find(user => user.openId === "sf-mock-supervisor");
    if (!candidate || !supervisor) return;
    const assetId = Number(
      (
        await db.insert(fileAssets).values({
          ownerUserId: candidate.id,
          category: "evidence",
          storageKey: `test-rescan-${Date.now()}.txt`,
          originalName: "rescan.txt",
          mimeType: "text/plain",
          byteSize: 12,
          securityStatus: "quarantined",
          scannerVerdict: "infected",
        })
      )[0].insertId
    );
    cleanup.push(async () => {
      await db.delete(outboxEvents).where(and(eq(outboxEvents.aggregateId, assetId), eq(outboxEvents.aggregateType, "file_asset")));
      await db.delete(auditLogs).where(and(eq(auditLogs.entityId, assetId), eq(auditLogs.entityType, "file_asset")));
      await db.delete(fileAssets).where(eq(fileAssets.id, assetId));
    });
    const supervisorCaller = appRouter.createCaller(contextFor(supervisor));
    await supervisorCaller.files.rescan({ assetId });
    const asset = await db.select().from(fileAssets).where(eq(fileAssets.id, assetId)).limit(1);
    expect(asset[0]?.securityStatus).toBe("pending");
    expect(asset[0]?.scannerVerdict).toBeNull();

    const idempotencyKey = `test-dead-requeue-${Date.now()}`;
    await db.insert(outboxEvents).values({
      eventId: `evt-${Date.now()}`,
      aggregateType: "attempt",
      aggregateId: 1,
      eventType: "attempt.submitted",
      payload: { attemptId: 1 },
      idempotencyKey,
      status: "dead",
      attemptCount: 8,
    });
    cleanup.push(async () => {
      await db.delete(outboxEvents).where(eq(outboxEvents.idempotencyKey, idempotencyKey));
    });
    await enqueueOutbox({
      aggregateType: "attempt",
      aggregateId: 1,
      eventType: "attempt.submitted",
      payload: { attemptId: 1 },
      idempotencyKey,
    });
    const requeued = await db.select().from(outboxEvents).where(eq(outboxEvents.idempotencyKey, idempotencyKey)).limit(1);
    expect(requeued[0]?.status).toBe("pending");
    expect(requeued[0]?.attemptCount).toBe(0);
  });

  it("validates multiple-choice drafts before they reach the database", () => {
    expect(
      collectTestDraftIssues({
        sections: [
          {
            questions: [
              {
                type: "multiple_choice",
                options: [{ id: "a" }],
                correctAnswers: [],
              },
            ],
          },
        ],
      }).length
    ).toBeGreaterThan(0);
    expect(
      collectTestDraftIssues({
        sections: [
          {
            questions: [
              {
                type: "multiple_choice",
                options: [{ id: "a" }, { id: "b" }],
                correctAnswers: ["a"],
              },
            ],
          },
        ],
      })
    ).toEqual([]);
  });

  it("does not invite a candidate account into a company reviewer seat", async () => {
    const db = await getDb();
    expect(db).toBeTruthy();
    if (!db) return;
    const mockUsers = await db.select().from(users).where(like(users.openId, "sf-mock-%"));
    const candidate = mockUsers.find(user => user.openId === "sf-mock-candidate");
    const company = mockUsers.find(user => user.openId === "sf-mock-company");
    if (!candidate || !company || !candidate.email) return;
    const companyCaller = appRouter.createCaller(contextFor(company));
    await expect(
      companyCaller.company.members.invite({ email: candidate.email })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const selfInvite = await companyCaller.company.members.invite({ email: company.email ?? "" });
    expect(selfInvite.alreadyMember).toBe(true);
  });
});
